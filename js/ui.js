import { Pane } from 'https://cdn.jsdelivr.net/npm/tweakpane@4.0.5/dist/tweakpane.min.js';
import { TARGET_DENSITY } from './calibrate.js';
import {
  state, rules, PALETTE, CPU_MAX_POP, GPU_MAX_POP, RULE_MODES, RULE_MODE_KEYS,
  MASS_MIN, MASS_MAX, WEIGHT_MIN, WEIGHT_MAX, rnd
} from './sim.js';

function renderRuleGrid(container, ruleArr, count, bandName){
  container.innerHTML = '';
  container.style.gridTemplateColumns = `9px repeat(${count}, 16px)`;
  container.className = 'grid';

  const headRow = document.createElement('div');
  headRow.style.display = 'contents';
  const blank = document.createElement('div');
  headRow.appendChild(blank);
  for (let c=0;c<count;c++){
    const hd = document.createElement('div');
    hd.style.display='flex'; hd.style.justifyContent='center'; hd.style.alignItems='flex-end';
    const dot = document.createElement('span'); dot.className='dot';
    dot.style.background = PALETTE[c].hex;
    hd.appendChild(dot);
    headRow.appendChild(hd);
  }
  container.appendChild(headRow);

  for (let r=0;r<count;r++){
    const rowWrap = document.createElement('div');
    rowWrap.style.display = 'contents';
    const rlabel = document.createElement('span'); rlabel.className='dot';
    rlabel.style.background = PALETTE[r].hex;
    rlabel.style.alignSelf = 'center';
    rowWrap.appendChild(rlabel);
    for (let c2=0;c2<count;c2++){
      const val = ruleArr[r*count+c2];
      const cell = document.createElement('div');
      cell.className = 'cell';
      const mag = Math.min(1, Math.abs(val));
      const base = val >= 0 ? 'var(--attract)' : 'var(--repel)';
      cell.style.background = `color-mix(in srgb, ${base} ${Math.round(mag*85+8)}%, var(--surface-2))`;
      cell.title = `${bandName}: ${PALETTE[r].name} ← ${PALETTE[c2].name}: ${val>=0?'+':''}${val.toFixed(2)}`;
      rowWrap.appendChild(cell);
    }
    container.appendChild(rowWrap);
  }
}

function renderMatrix(){
  const count = state.groupCount;
  renderRuleGrid(document.getElementById('matrixNear'), rules.near, count, 'Near');
  renderRuleGrid(document.getElementById('matrixFar'), rules.far, count, 'Far');
}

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

  const btnPause = byId('btnPause');
  btnPause.addEventListener('click', () => {
    state.paused = !state.paused;
    btnPause.textContent = state.paused ? 'Resume' : 'Pause';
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
    btnSettings.setAttribute('aria-expanded', String(open));
    try { localStorage.setItem(SETTINGS_KEY, open ? '1' : '0'); } catch {}
  }
  const toggle = () => setSettingsOpen(!document.body.classList.contains('settings-open'));
  btnSettings.addEventListener('click', toggle);
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'h' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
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
  return { setSettingsOpen };
}

export function buildUI(handlers){
  // On phones the title card is a one-line strip; tapping it shrinks it to
  // just the name and back. Remembered per browser. Desktop ignores it.
  const tag = document.querySelector('.tag');
  const TAG_KEY = 'tidepool-tag-collapsed';
  try { if (localStorage.getItem(TAG_KEY) === '1') tag.classList.add('collapsed'); } catch {}
  tag.addEventListener('click', () => {
    if (!window.matchMedia('(max-width: 620px)').matches) return;
    const collapsed = tag.classList.toggle('collapsed');
    try { localStorage.setItem(TAG_KEY, collapsed ? '1' : '0'); } catch {}
  });

  const { setSettingsOpen } = buildActionBar(handlers);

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
  const groupBinding = colonyPane.addBinding(groupProxy, 'groupCount', { label: 'Groups', min: 1, max: 6, step: 1 })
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
  const spaceBinding = motionPane.addBinding(state, 'spaceSize', { label: 'Space', min: 600, max: 20000, step: 200 })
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
    state.spaceSize = Math.min(20000, Math.max(600, Math.round(fit / 200) * 200));
    state.timeScale = +rnd(0.1, 4).toFixed(1);
    handlers.onDynamics(true);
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

  return { refreshMatrix: renderMatrix, refreshPhysiology: refreshPhysiologyUI, refreshDynamics, refreshRecipe, setHistory, flashShare, setReadout, setEngine, setEngineAvailability, setSettingsOpen };
}
