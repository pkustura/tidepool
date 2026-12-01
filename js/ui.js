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

export function buildUI(handlers){
  const pane = new Pane({ title: 'Instrument', container: document.getElementById('controls') });

  // On phones the panel is a bottom sheet behind a toggle, and the big
  // folders start collapsed so the sheet opens short. Same breakpoint as
  // the CSS media query.
  const isNarrow = window.matchMedia('(max-width: 620px)').matches;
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

  const sheetBtn = document.getElementById('controlsToggle');
  sheetBtn.addEventListener('click', () => {
    const open = document.body.classList.toggle('sheet-open');
    sheetBtn.setAttribute('aria-expanded', String(open));
    sheetBtn.textContent = open ? 'Close' : 'Controls';
  });

  const engineBinding = pane.addBinding(state, 'engine', { label: 'Engine', options: { CPU: 'cpu', WebGPU: 'webgpu' } })
    .on('change', (ev) => handlers.onEngine(ev.value));
  const engineNote = document.createElement('div');
  engineNote.id = 'engineNote';
  engineNote.style.cssText = 'display:none; padding:2px 8px 6px; font-size:11px; color:var(--ink-dim);';
  engineBinding.element.after(engineNote);

  pane.addButton({ title: 'New colony' }).on('click', () => handlers.onNewColony());
  pane.addButton({ title: 'Scatter' }).on('click', () => handlers.onScatter());

  const btnPause = pane.addButton({ title: 'Pause' });
  btnPause.on('click', () => {
    state.paused = !state.paused;
    btnPause.title = state.paused ? 'Resume' : 'Pause';
  });

  // Tweakpane fires change handlers when a binding is refreshed from code.
  // While the code updates the panel itself (restoring a colony, auto-size),
  // `suppress` makes those handlers ignore the echo, so e.g. refreshing
  // Group doesn't reroll the colony it's restoring.
  let suppress = false;
  const unlessSuppressed = (fn) => (...args) => { if (!suppress) fn(...args); };

  // History: every colony this session, newest last (main.js keeps the list).
  const histFolder = pane.addFolder({ title: 'History', expanded: true });
  const histProxy = { index: 0 };
  let histList = null;
  const btnPrev = histFolder.addButton({ title: '◀ Previous' }).on('click', () => handlers.onHistoryStep(-1));
  const btnNext = histFolder.addButton({ title: 'Next ▶' }).on('click', () => handlers.onHistoryStep(1));
  const btnShare = histFolder.addButton({ title: 'Share link' }).on('click', () => handlers.onShare());
  let shareTimer = 0;
  function flashShare(text){
    btnShare.title = text;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => { btnShare.title = 'Share link'; }, 1500);
  }
  // Rebuilt whenever the list changes, since a list's options are fixed.
  function setHistory({ labels, current }){
    suppress = true;
    if (histList) histList.dispose();
    histProxy.index = current;
    histList = histFolder.addBinding(histProxy, 'index', {
      label: 'Specimen', index: 0,
      options: Object.fromEntries(labels.map((label, i) => [label, i]))
    }).on('change', unlessSuppressed((ev) => handlers.onHistorySelect(ev.value)));
    suppress = false;
    btnPrev.disabled = current <= 0;
    btnNext.disabled = current >= labels.length - 1;
  }

  // Stir: when on, a drag stirs the water instead of panning. The floating
  // Stir button mirrors it on phones, where the panel sits behind a sheet.
  const stirBtn = document.getElementById('stirToggle');
  function syncStir(){
    stirBtn.setAttribute('aria-pressed', String(state.stirEnabled));
    stirBtn.classList.toggle('on', state.stirEnabled);
    handlers.onStir();
  }
  const stirBinding = pane.addBinding(state, 'stirEnabled', { label: 'Stir' })
    .on('change', syncStir);
  pane.addBinding(state, 'stirStrength', { label: 'Stir strength', min: 0.5, max: 20, step: 0.5 });
  stirBtn.addEventListener('click', () => {
    state.stirEnabled = !state.stirEnabled;
    stirBinding.refresh();
    syncStir();
  });

  const regimeOptions = Object.fromEntries(RULE_MODE_KEYS.map((k) => [RULE_MODES[k].label, k]));
  const regimeBinding = pane.addBinding(state, 'ruleMode', { label: 'Regime', options: regimeOptions })
    .on('change', unlessSuppressed(() => handlers.onNewColony()));

  // Group drives a stand-in value and only takes effect on release (and only
  // if it changed): every tick of a drag used to reroll the colony, add a
  // history entry, and briefly run the sim with a group count that didn't
  // match its rules.
  const groupProxy = { groupCount: state.groupCount };
  const groupBinding = pane.addBinding(groupProxy, 'groupCount', { label: 'Group', min: 1, max: 6, step: 1 })
    .on('change', unlessSuppressed((ev) => {
      if (!ev.last || ev.value === state.groupCount) return;
      state.groupCount = ev.value;
      handlers.onNewColony();
    }));

  // Render, not physics: the frame fades by (1 - trailAlpha) instead of
  // being cleared. High = long comet trails, low = crisp dots.
  pane.addBinding(state, 'trailAlpha', { label: 'Trail', min: 0.02, max: 1, step: 0.01 });

  pane.addBinding(state, 'theme', { label: 'Theme', options: { Dark: 'dark', Light: 'light', System: 'system' } })
    .on('change', (ev) => handlers.onTheme(ev.value));

  const dynFolder = pane.addFolder({ title: 'Dynamics', expanded: !isNarrow });
  // Rebuilt when the engine changes, since the limit depends on it. index 0
  // keeps it first in the folder.
  let popBinding = null;
  function buildPopulation(max){
    if (popBinding) popBinding.dispose();
    popBinding = dynFolder.addBinding(state, 'population', { label: 'Population', min: 200, max, step: 100, index: 0 })
      .on('change', unlessSuppressed((ev) => { if (ev.last) handlers.onPopulation(); }));   // reseed once per drag, not per input event
  }
  buildPopulation(state.engine === 'webgpu' ? GPU_MAX_POP : CPU_MAX_POP);
  const momentumBinding = dynFolder.addBinding(state, 'momentum', { label: 'Momentum', min: 0.5, max: 0.99, step: 0.01 });
  const reachBinding = dynFolder.addBinding(state, 'reach', { label: 'Reach', min: 15, max: 150, step: 5 })
    .on('change', unlessSuppressed(() => handlers.onDynamics(false)));
  const spaceBinding = dynFolder.addBinding(state, 'spaceSize', { label: 'Space', min: 600, max: 20000, step: 200 })
    .on('change', unlessSuppressed(() => handlers.onDynamics(true)));
  dynFolder.addBinding(state, 'timeScale', { label: 'Speed', min: 0.1, max: 4, step: 0.1 });
  // Re-time this device and resize the colony to suit it (js/calibrate.js).
  dynFolder.addButton({ title: 'Fit to device' }).on('click', () => handlers.onFitToDevice());
  dynFolder.addButton({ title: 'Randomize' }).on('click', () => {
    state.momentum = +rnd(0.5, 0.99).toFixed(2);
    state.reach = Math.round(rnd(15, 150) / 5) * 5;
    // Around the space that holds this population at the target density
    // (half to double the density), so a huge colony is never crammed into
    // a tiny tank.
    const fit = Math.sqrt(state.population / TARGET_DENSITY) * rnd(0.71, 1.4);
    state.spaceSize = Math.min(20000, Math.max(600, Math.round(fit / 200) * 200));
    state.timeScale = +rnd(0.1, 4).toFixed(1);
    handlers.onDynamicsRandomize();
    pane.refresh();
  });

  // After auto-size sets population and space. Not pane.refresh(): that
  // re-reads the Mass/Ratio proxies and would overwrite live masses.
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

  const physioFolder = pane.addFolder({ title: 'Physiology', expanded: !isNarrow });
  // The Randomize button is disposed and re-added last on every refresh so
  // it stays pinned to the bottom, below the rebuilt Mass/Ratio folders.
  let massFolder, ratioFolder, btnPhysioRandom;
  function refreshPhysiologyUI(){
    if (massFolder) massFolder.dispose();
    if (ratioFolder) ratioFolder.dispose();
    if (btnPhysioRandom) btnPhysioRandom.dispose();
    massFolder = physioFolder.addFolder({ title: 'Mass', expanded: true });
    ratioFolder = physioFolder.addFolder({ title: 'Ratio', expanded: false });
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
    btnPhysioRandom = physioFolder.addButton({ title: 'Randomize' }).on('click', () => {
      handlers.onPhysioRandomize();
      refreshPhysiologyUI();
    });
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
    // Not pane.refresh(): that re-reads the Mass/Ratio proxies, whose stale
    // copies would overwrite live rules.
    engineBinding.refresh();
  }
  function setEngineAvailability(available, note){
    engineBinding.disabled = !available;
    engineNote.textContent = available ? '' : note;
    engineNote.style.display = available ? 'none' : 'block';
  }

  return { refreshMatrix: renderMatrix, refreshPhysiology: refreshPhysiologyUI, refreshDynamics, refreshRecipe, setCaps, setHistory, flashShare, setReadout, setEngine, setEngineAvailability };
}
