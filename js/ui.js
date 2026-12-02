import { Pane } from 'https://cdn.jsdelivr.net/npm/tweakpane@4.0.5/dist/tweakpane.min.js';
import { TARGET_DENSITY } from './calibrate.js';
import { createAffinities } from './affinities.js';
import {
  state, rules, PALETTE, MAX_GROUPS, CPU_MAX_POP, GPU_MAX_POP, SPACE_MAX, RULE_MODES, RULE_MODE_KEYS,
  MASS_MIN, MASS_MAX, WEIGHT_MIN, WEIGHT_MAX, rnd
} from './sim.js';

// Below this width the settings are a tabbed bottom sheet. Same breakpoint as
// the CSS media query.
const narrow = window.matchMedia('(max-width: 899.98px)');

const SETTINGS_KEY = 'tidepool-settings-open';

// A second, quieter line under a control's name. Returns the binding.
function hint(binding, text){
  const el = document.createElement('span');
  el.className = 'hint';
  el.textContent = text;
  binding.element.querySelector('.tp-lblv_l').append(el);
  return binding;
}

// Action bar, settings and section folding: plain HTML, wired here.
function buildActionBar(handlers){
  const byId = (id) => document.getElementById(id);
  byId('btnPrev').addEventListener('click', () => handlers.onHistoryStep(-1));
  byId('btnNext').addEventListener('click', () => handlers.onHistoryStep(1));
  byId('btnNew').addEventListener('click', () => handlers.onNewColony());
  byId('btnScatter').addEventListener('click', () => handlers.onScatter());
  byId('btnShare').addEventListener('click', () => handlers.onShare());

  // Pause and Scatter move into the sheet on narrow windows.
  const sheetButton = (action) => document.querySelector(`#sheetActions [data-action="${action}"]`);
  sheetButton('scatter').addEventListener('click', () => handlers.onScatter());
  const pauseButtons = [byId('btnPause'), sheetButton('pause')];
  for (const btn of pauseButtons) btn.addEventListener('click', () => {
    state.paused = !state.paused;
    for (const b of pauseButtons) b.textContent = state.paused ? 'Resume' : 'Pause';
  });

  // Stir: when on, a drag stirs the water instead of panning.
  const btnStir = byId('stirToggle');
  btnStir.addEventListener('click', () => {
    state.stirEnabled = !state.stirEnabled;
    btnStir.setAttribute('aria-pressed', String(state.stirEnabled));
    handlers.onStir();
  });

  const btnSettings = byId('btnSettings');
  function setSettingsOpen(open){
    document.body.classList.toggle('settings-open', open);
    handlers.onSettingsToggle();
    btnSettings.setAttribute('aria-expanded', String(open));
    try { localStorage.setItem(SETTINGS_KEY, open ? '1' : '0'); } catch {}
  }
  const toggle = () => setSettingsOpen(!document.body.classList.contains('settings-open'));
  btnSettings.addEventListener('click', toggle);
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'h' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
    if (e.target instanceof Element && e.target.closest('input, select, textarea')) return;
    toggle();
  });
  let saved = null;
  try { saved = localStorage.getItem(SETTINGS_KEY); } catch {}
  setSettingsOpen(saved === '1');

  for (const section of document.querySelectorAll('.section')){
    const head = section.querySelector('.section-head');
    head.addEventListener('click', () => {
      const folded = section.classList.toggle('folded');
      head.setAttribute('aria-expanded', String(!folded));
    });
  }
  buildTabs(handlers.onSettingsToggle);
  return { setSettingsOpen };
}

// Tabs over the sections, for the narrow sheet. The sections are ordinary
// headed blocks on wide windows, so their tab roles come and go with it.
function buildTabs(onChange){
  const tabs = [...document.querySelectorAll('#sectionTabs [role="tab"]')];
  const sectionOf = (tab) => document.querySelector(`.section[data-section="${tab.dataset.tab}"]`);
  function select(tab){
    for (const t of tabs){
      t.setAttribute('aria-selected', String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
      sectionOf(t).classList.toggle('active', t === tab);
    }
    onChange();
  }
  function syncRoles(){
    for (const t of tabs){
      const section = sectionOf(t);
      if (narrow.matches){
        section.setAttribute('role', 'tabpanel');
        section.setAttribute('aria-label', t.textContent);
      } else {
        section.removeAttribute('role');
        section.removeAttribute('aria-label');
      }
    }
    onChange();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    });
  });
  narrow.addEventListener('change', syncRoles);
  select(tabs[0]);
  syncRoles();
}

export function buildUI(handlers){
  // On phones the title card is a one-line strip; tapping it shrinks it to
  // just the name and back. Remembered per browser. Desktop ignores it.
  const tag = document.querySelector('.tag');
  const TAG_KEY = 'tidepool-tag-collapsed';
  try { if (localStorage.getItem(TAG_KEY) === '1') tag.classList.add('collapsed'); } catch {}
  tag.addEventListener('click', () => {
    if (!narrow.matches) return;
    const collapsed = tag.classList.toggle('collapsed');
    try { localStorage.setItem(TAG_KEY, collapsed ? '1' : '0'); } catch {}
  });

  const byId = (id) => document.getElementById(id);
  const affinities = createAffinities({
    nearEl: byId('matrixNear'), farEl: byId('matrixFar'), stageEl: document.querySelector('.stage'),
    resetBtn: byId('btnResetAffinities'),
    getRules: handlers.affinities, isEdited: handlers.affinitiesEdited, onReset: handlers.onResetAffinities
  });
  const { setSettingsOpen } = buildActionBar({ ...handlers, onSettingsToggle: affinities.close });

  // One untitled pane per section. Never refresh speciesPane: that re-reads
  // the Mass/Ratio proxies, whose stale copies would overwrite live rules.
  const paneFor = (name) => new Pane({ container: document.querySelector(`.section[data-section="${name}"] .pane`) });
  const colonyPane = paneFor('colony');
  const speciesPane = paneFor('species');
  const motionPane = paneFor('motion');
  const viewPane = paneFor('view');

  // Tweakpane fires change handlers when a binding is refreshed from code.
  // While the code updates the panel itself (restoring a colony, auto-size),
  // `suppress` makes those handlers ignore the echo, so e.g. refreshing
  // Groups doesn't reroll the colony it's restoring.
  let suppress = false;
  const unlessSuppressed = (fn) => (...args) => { if (!suppress) fn(...args); };

  // --- Colony ---
  const regimeOptions = Object.fromEntries(RULE_MODE_KEYS.map((k) => [RULE_MODES[k].label, k]));
  const regimeBinding = colonyPane.addBinding(state, 'ruleMode', { label: 'Regime', options: regimeOptions })
    .on('change', unlessSuppressed(() => handlers.onNewColony()));
  hint(regimeBinding, 'How affinities are chosen');

  // Groups drives a stand-in value and only takes effect on release (and only
  // if it changed): every tick of a drag used to reroll the colony, add a
  // history entry, and briefly run the sim with a group count that didn't
  // match its rules.
  const groupProxy = { groupCount: state.groupCount };
  const groupBinding = colonyPane.addBinding(groupProxy, 'groupCount', { label: 'Groups', min: 1, max: MAX_GROUPS, step: 1 })
    .on('change', unlessSuppressed((ev) => {
      if (!ev.last || ev.value === state.groupCount) return;
      state.groupCount = ev.value;
      handlers.onNewColony();
    }));

  // Rebuilt when the engine changes, since the limit depends on it.
  let popBinding = null;
  function buildPopulation(max){
    if (popBinding) popBinding.dispose();
    popBinding = colonyPane.addBinding(state, 'population', { label: 'Population', min: 200, max, step: 100, index: 2 })
      .on('change', unlessSuppressed((ev) => { if (ev.last) handlers.onPopulation(); }));   // reseed once per drag, not per input event
  }
  buildPopulation(state.engine === 'webgpu' ? GPU_MAX_POP : CPU_MAX_POP);

  // History: every colony this session, newest last (main.js keeps the list).
  // Rebuilt whenever the list changes, since a list's options are fixed.
  const btnPrev = document.getElementById('btnPrev');
  const btnNext = document.getElementById('btnNext');
  const histProxy = { index: 0 };
  let histList = null;
  function setHistory({ labels, current }){
    suppress = true;
    if (histList) histList.dispose();
    histProxy.index = current;
    histList = colonyPane.addBinding(histProxy, 'index', {
      label: 'Specimen', index: 3,
      options: Object.fromEntries(labels.map((label, i) => [label, i]))
    }).on('change', unlessSuppressed((ev) => handlers.onHistorySelect(ev.value)));
    suppress = false;
    btnPrev.disabled = current <= 0;
    btnNext.disabled = current >= labels.length - 1;
  }
  const btnShare = document.getElementById('btnShare');
  let shareTimer = 0;
  function flashShare(text){
    btnShare.textContent = text;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => { btnShare.textContent = 'Share'; }, 1500);
  }

  // --- Species ---
  // The Randomize button is disposed and re-added last on every refresh so
  // it stays pinned to the bottom, below the rebuilt Mass/Ratio folders.
  let massFolder, ratioFolder, btnPhysioRandom;
  function refreshPhysiologyUI(){
    if (massFolder) massFolder.dispose();
    if (ratioFolder) ratioFolder.dispose();
    if (btnPhysioRandom) btnPhysioRandom.dispose();
    massFolder = speciesPane.addFolder({ title: 'Mass', expanded: true });
    ratioFolder = speciesPane.addFolder({ title: 'Ratio', expanded: false });
    // `let i` gives each iteration's closures their own binding, so the
    // old IIFE-per-iteration workaround this used under `var` is gone.
    for (let i=0;i<state.groupCount;i++){
      const mProxy = { v: rules.mass[i] };
      massFolder.addBinding(mProxy, 'v', { label: PALETTE[i].name, min: MASS_MIN, max: MASS_MAX, step: 0.05 })
        .on('change', (ev) => { rules.mass[i] = ev.value; });
      const rProxy = { v: rules.weight[i] };
      ratioFolder.addBinding(rProxy, 'v', { label: PALETTE[i].name, min: WEIGHT_MIN, max: WEIGHT_MAX, step: 0.05 })
        .on('change', (ev) => { rules.weight[i] = ev.value; handlers.onRatio(); });
    }
    btnPhysioRandom = speciesPane.addButton({ title: 'Randomize species' }).on('click', () => {
      handlers.onPhysioRandomize();
      refreshPhysiologyUI();
    });
  }

  // --- Motion ---
  const reachBinding = motionPane.addBinding(state, 'reach', { label: 'Reach', min: 15, max: 150, step: 5 })
    .on('change', unlessSuppressed(() => handlers.onDynamics(false)));
  hint(reachBinding, 'How far they sense');
  const momentumBinding = motionPane.addBinding(state, 'momentum', { label: 'Momentum', min: 0.5, max: 0.99, step: 0.01 });
  hint(momentumBinding, 'How long they coast');
  motionPane.addBinding(state, 'timeScale', { label: 'Speed', min: 0.1, max: 4, step: 0.1 });
  const spaceBinding = motionPane.addBinding(state, 'spaceSize', { label: 'Space', min: 600, max: SPACE_MAX, step: 200 })
    .on('change', unlessSuppressed(() => handlers.onDynamics(true)));
  hint(spaceBinding, 'Size of the pool');
  motionPane.addBinding(state, 'stirStrength', { label: 'Stir strength', min: 0.5, max: 20, step: 0.5 });
  motionPane.addButton({ title: 'Randomize motion' }).on('click', () => {
    state.momentum = +rnd(0.5, 0.99).toFixed(2);
    state.reach = Math.round(rnd(15, 150) / 5) * 5;
    // Around the space that holds this population at the target density
    // (half to double the density), so a huge colony is never crammed into
    // a tiny tank.
    const fit = Math.sqrt(state.population / TARGET_DENSITY) * rnd(0.71, 1.4);
    state.spaceSize = Math.min(SPACE_MAX, Math.max(600, Math.round(fit / 200) * 200));
    state.timeScale = +rnd(0.1, 4).toFixed(1);
    handlers.onDynamicsRandomize();
    motionPane.refresh();
  });

  // --- View ---
  // Render, not physics: the frame fades by (1 - trailAlpha) instead of
  // being cleared. High = long comet trails, low = crisp dots.
  hint(viewPane.addBinding(state, 'trailAlpha', { label: 'Trail', min: 0.02, max: 1, step: 0.01 }), 'Length of the glow');
  viewPane.addBinding(state, 'theme', { label: 'Theme', options: { Dark: 'dark', Light: 'light', System: 'system' } })
    .on('change', (ev) => handlers.onTheme(ev.value));
  const engineBinding = viewPane.addBinding(state, 'engine', { label: 'Engine', options: { CPU: 'cpu', WebGPU: 'webgpu' } })
    .on('change', (ev) => handlers.onEngine(ev.value));
  const engineNote = document.createElement('div');
  engineNote.id = 'engineNote';
  engineNote.style.cssText = 'display:none; padding:2px 8px 6px; font-size:11px; color:var(--ink-dim);';
  engineBinding.element.after(engineNote);
  // Re-time this device and resize the colony to suit it (js/calibrate.js).
  viewPane.addButton({ title: 'Fit to device' }).on('click', () => handlers.onFitToDevice());

  // After auto-size sets population and space.
  function refreshDynamics(){
    suppress = true;
    popBinding.refresh();
    spaceBinding.refresh();
    suppress = false;
  }
  // This device's limits (js/calibrate.js), which move as the sliders do: each
  // depends on the other two, never on its own slider's value, so the one
  // being dragged keeps its range. Changing a range fires no change event.
  function setCaps({ populationMax, reachMax, spaceMin }){
    popBinding.max = populationMax;
    reachBinding.max = reachMax;
    spaceBinding.min = spaceMin;
  }
  // After a colony is restored: every recipe-backed control at once.
  function refreshRecipe(){
    suppress = true;
    groupProxy.groupCount = state.groupCount;
    for (const b of [regimeBinding, groupBinding, momentumBinding, reachBinding, popBinding, spaceBinding]) b.refresh();
    suppress = false;
  }

  // Readout elements.
  const genEl = document.getElementById('genStat');
  const popEl = document.getElementById('popStat');
  const frameEl = document.getElementById('frameStat');
  const fpsEl = document.getElementById('fpsStat');
  function setReadout({ frameMs, fps, population, generation }){
    if (generation !== undefined && genEl) genEl.textContent = generation.toLocaleString();
    if (population !== undefined && popEl) popEl.textContent = population;
    if (frameMs !== undefined && frameEl) frameEl.textContent = frameMs.toFixed(1) + ' ms';
    if (fps !== undefined && fpsEl) fpsEl.textContent = String(Math.round(fps));
  }

  // Engine changed (or a switch failed): update the select and the population limit.
  function setEngine(name){
    state.engine = name;
    buildPopulation(name === 'webgpu' ? GPU_MAX_POP : CPU_MAX_POP);
    engineBinding.refresh();
  }
  function setEngineAvailability(available, note){
    engineBinding.disabled = !available;
    engineNote.textContent = available ? '' : note;
    engineNote.style.display = available ? 'none' : 'block';
  }

  return { refreshMatrix: affinities.render, refreshPhysiology: refreshPhysiologyUI, refreshDynamics, refreshRecipe, setCaps, setHistory, flashShare, setReadout, setEngine, setEngineAvailability, setSettingsOpen };
}
