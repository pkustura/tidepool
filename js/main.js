import { Pane } from 'https://cdn.jsdelivr.net/npm/tweakpane@4.0.5/dist/tweakpane.min.js';
import {
  state, rules, world, pointer, PALETTE, RULE_MODES, RULE_MODE_KEYS,
  MASS_MIN, MASS_MAX, WEIGHT_MIN, WEIGHT_MAX, MIN_ZOOM, MAX_ZOOM,
  rnd, clamp, makeRules, initMass, initWeights, seedColony, scatterColony
} from './sim.js';
import { camera, view, fitCamera, screenToWorld } from './camera.js';
import { createCpuEngine } from './cpu-engine.js';

  const canvas = document.getElementById('pool');
  const engine = createCpuEngine(canvas);

  function resize(){
    const r = canvas.getBoundingClientRect();
    view.w = r.width; view.h = r.height;
    engine.resize();
  }
  // Watch the canvas box itself rather than the window. Mobile Chrome can
  // lay the page out at a transitional size (e.g. opening from another
  // app) and never fire a window resize once it settles, leaving the pixel
  // buffer a different shape from its box and stretching every particle.
  // The observer fires whenever the box's real size changes, window
  // resizes included.
  new ResizeObserver(resize).observe(canvas);

  // Background color for the trail wash, read from CSS once and again when
  // the OS color scheme flips (the stylesheet swaps --bg on that query).
  let bgRgb = [0xED, 0xF1, 0xEA];
  function readBg(){
    const css = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const v = parseInt((css.length === 7 ? css : '#edf1ea').replace('#',''), 16);
    bgRgb = [(v>>16)&255, (v>>8)&255, v&255];
  }
  readBg();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readBg);

  // Live particle count, for the readout.
  let colonyN = 0;
  function loadColony(colony){
    engine.load(colony);
    colonyN = colony.n;
  }

  // Space or reach changed: resize the world, the engine's grid and the camera.
  function applyDynamics(){
    world.w = state.spaceSize;
    world.h = state.spaceSize;
    engine.setGrid();
    fitCamera();
  }

  function newColony(){
    state.specimenNo++;
    document.getElementById('specimenNo').textContent = String(state.specimenNo).padStart(4,'0');
    makeRules(state.groupCount);
    initMass(state.groupCount);
    initWeights(state.groupCount);
    loadColony(seedColony(state.population));
    state.generation = 0;
    renderMatrix();
    refreshPhysiologyUI();
  }

  function scatter(){
    engine.readParticles().then((colony) => {
      scatterColony(colony);
      loadColony(colony);
    });
  }

  // --- pointer stir ---
  function pointerPos(e){
    const r = canvas.getBoundingClientRect();
    const sx = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    const sy = (e.touches ? e.touches[0].clientY : e.clientY) - r.top;
    // screen (CSS px) -> world space, so stir math stays in the same
    // coordinates as particle positions regardless of pan/zoom
    return {
      x: camera.cx + (sx - view.w/2)/camera.zoom,
      y: camera.cy + (sy - view.h/2)/camera.zoom
    };
  }
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const wx = camera.cx + (sx - view.w/2)/camera.zoom;
    const wy = camera.cy + (sy - view.h/2)/camera.zoom;
    const newZoom = clamp(camera.zoom * Math.exp(-e.deltaY*0.0015), MIN_ZOOM, MAX_ZOOM);
    camera.cx = wx - (sx - view.w/2)/newZoom;
    camera.cy = wy - (sy - view.h/2)/newZoom;
    camera.zoom = newZoom;
  }, { passive:false });
  // plain drag pans the camera; shift+drag stirs the water. Decided once
  // at pointerdown so a drag doesn't switch modes mid-gesture.
  let dragMode = null; // 'pan' | 'stir'
  const dragLast = { x:0, y:0 };

  // --- touch gestures ---
  // Phones have no shift key, so touch gets its own mapping: one finger
  // stirs, two fingers pan and pinch-zoom like a map. Mouse and pen keep
  // the drag / shift-drag / wheel scheme. Once a gesture has used two
  // fingers it stays a camera gesture until every finger lifts — otherwise
  // lifting one finger mid-pinch would start a stir under the other.
  const touches = new Map(); // pointerId -> {x, y} in canvas CSS px
  let touchCamera = false;
  let pinchLast = null;      // {mx, my, dist} as of the previous move

  function canvasXY(e){
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function pinchState(){
    const [a, b] = touches.values();
    return { mx: (a.x+b.x)/2, my: (a.y+b.y)/2, dist: Math.hypot(a.x-b.x, a.y-b.y) };
  }
  function stirAt(s){
    const w = screenToWorld(s.x, s.y);
    pointer.active = true; pointer.x = w.x; pointer.y = w.y;
  }

  function touchDown(e){
    const s = canvasXY(e);
    touches.set(e.pointerId, s);
    if (touches.size === 1 && !touchCamera){
      stirAt(s);
    } else if (touches.size >= 2){
      touchCamera = true;
      pointer.active = false;
      pinchLast = pinchState();
    }
  }
  function touchMove(e){
    if (!touches.has(e.pointerId)) return;
    const s = canvasXY(e);
    touches.set(e.pointerId, s);
    if (!touchCamera){ stirAt(s); return; }
    if (touches.size < 2) return;
    const now = pinchState();
    // Pan by how far the midpoint moved, then zoom about the new midpoint,
    // so the world point between the fingers stays between the fingers.
    camera.cx -= (now.mx - pinchLast.mx)/camera.zoom;
    camera.cy -= (now.my - pinchLast.my)/camera.zoom;
    if (pinchLast.dist > 0 && now.dist > 0){
      const w = screenToWorld(now.mx, now.my);
      const newZoom = clamp(camera.zoom * now.dist/pinchLast.dist, MIN_ZOOM, MAX_ZOOM);
      camera.cx = w.x - (now.mx - view.w/2)/newZoom;
      camera.cy = w.y - (now.my - view.h/2)/newZoom;
      camera.zoom = newZoom;
    }
    pinchLast = now;
  }
  function touchUp(e){
    touches.delete(e.pointerId);
    if (touches.size === 0){
      touchCamera = false;
      pointer.active = false;
      pinchLast = null;
    } else if (touchCamera && touches.size >= 2){
      // The finger pair changed; rebase so the camera doesn't jump.
      pinchLast = pinchState();
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch'){ touchDown(e); return; }
    const r = canvas.getBoundingClientRect();
    dragLast.x = e.clientX - r.left;
    dragLast.y = e.clientY - r.top;
    if (e.shiftKey){
      dragMode = 'stir';
      pointer.active = true;
      const p = pointerPos(e); pointer.x = p.x; pointer.y = p.y;
      canvas.style.cursor = 'crosshair';
    } else {
      dragMode = 'pan';
      canvas.style.cursor = 'grabbing';
    }
  });
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch'){ touchMove(e); return; }
    if (!dragMode) return;
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (dragMode === 'stir'){
      const p = pointerPos(e); pointer.x = p.x; pointer.y = p.y;
    } else {
      camera.cx -= (sx - dragLast.x)/camera.zoom;
      camera.cy -= (sy - dragLast.y)/camera.zoom;
    }
    dragLast.x = sx; dragLast.y = sy;
  });
  // pointercancel shares the release path: phones cancel touches during
  // system gestures, and without it a drag would be left stuck on.
  function pointerEnd(e){
    if (e.pointerType === 'touch'){ touchUp(e); return; }
    pointer.active = false;
    dragMode = null;
    canvas.style.cursor = 'grab';
  }
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);
  canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && !dragMode) canvas.style.cursor = 'crosshair';
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && !dragMode) canvas.style.cursor = 'grab';
  });

  const genEl = document.getElementById('genStat');
  const popEl = document.getElementById('popStat');

  let stepAcc = 0;
  window.__prof = { step: 0, draw: 0, frames: 0 };
  // Test hook; the API is listed in the plan and kept stable.
  window.__sim = {
    state, rules, camera, pointer, newColony, applyDynamics,
    stepN(n){ for (let i=0;i<n;i++) engine.step(); },
    particles(){ return engine.readParticles(); }
  };
  function loop(){
    if (!state.paused){
      // fixed-step physics decoupled from render rate: timeScale > 1 runs
      // multiple steps per frame, timeScale < 1 skips frames, so the same
      // dynamics can be examined slower or faster without changing them
      stepAcc += state.timeScale;
      const t0 = performance.now();
      while (stepAcc >= 1){
        engine.step();
        state.generation++;
        stepAcc -= 1;
      }
      window.__prof.step += performance.now() - t0;
    }
    const t1 = performance.now();
    engine.draw({ trailAlpha: state.trailAlpha, bg: bgRgb });
    window.__prof.draw += performance.now() - t1;
    window.__prof.frames++;
    if (state.generation % 6 === 0){
      genEl.textContent = state.generation.toLocaleString();
      popEl.textContent = colonyN;
    }
    requestAnimationFrame(loop);
  }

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

  // --- controls wiring (Tweakpane) ---
  const pane = new Pane({ title: 'Instrument', container: document.getElementById('controls') });

  // On phones the panel is a bottom sheet behind a toggle, and the big
  // folders start collapsed so the sheet opens short. Same breakpoint as
  // the CSS media query.
  const isNarrow = window.matchMedia('(max-width: 620px)').matches;
  const sheetBtn = document.getElementById('controlsToggle');
  sheetBtn.addEventListener('click', () => {
    const open = document.body.classList.toggle('sheet-open');
    sheetBtn.setAttribute('aria-expanded', String(open));
    sheetBtn.textContent = open ? 'Close' : 'Controls';
  });

  pane.addButton({ title: 'New colony' }).on('click', newColony);
  pane.addButton({ title: 'Scatter' }).on('click', scatter);

  const btnPause = pane.addButton({ title: 'Pause' });
  btnPause.on('click', () => {
    state.paused = !state.paused;
    btnPause.title = state.paused ? 'Resume' : 'Pause';
  });

  const regimeOptions = Object.fromEntries(RULE_MODE_KEYS.map((k) => [RULE_MODES[k].label, k]));
  pane.addBinding(state, 'ruleMode', { label: 'Regime', options: regimeOptions }).on('change', newColony);

  pane.addBinding(state, 'groupCount', { label: 'Group', min: 1, max: 6, step: 1 }).on('change', newColony);

  // Render, not physics — how much the previous frame fades instead of
  // being cleared. Low = long comet trails, high = crisp/no trail.
  pane.addBinding(state, 'trailAlpha', { label: 'Trail', min: 0.02, max: 1, step: 0.01 });

  const dynFolder = pane.addFolder({ title: 'Dynamics', expanded: !isNarrow });
  dynFolder.addBinding(state, 'population', { label: 'Population', min: 200, max: 50000, step: 100 })
    .on('change', () => { loadColony(seedColony(state.population)); });
  dynFolder.addBinding(state, 'momentum', { label: 'Momentum', min: 0.5, max: 0.99, step: 0.01 });
  dynFolder.addBinding(state, 'reach', { label: 'Reach', min: 15, max: 150, step: 5 })
    .on('change', () => engine.setGrid());
  dynFolder.addBinding(state, 'spaceSize', { label: 'Space', min: 600, max: 6000, step: 200 })
    .on('change', applyDynamics);
  dynFolder.addBinding(state, 'timeScale', { label: 'Speed', min: 0.1, max: 4, step: 0.1 });
  dynFolder.addButton({ title: 'Randomize' }).on('click', () => {
    state.momentum = +rnd(0.5, 0.99).toFixed(2);
    state.reach = Math.round(rnd(15, 150) / 5) * 5;
    state.spaceSize = Math.round(rnd(600, 6000) / 200) * 200;
    state.timeScale = +rnd(0.1, 4).toFixed(1);
    applyDynamics();
    pane.refresh();
  });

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
        .on('change', (ev) => { rules.weight[i] = ev.value; loadColony(seedColony(state.population)); });
    }
    btnPhysioRandom = physioFolder.addButton({ title: 'Randomize' }).on('click', () => {
      initMass(state.groupCount);
      initWeights(state.groupCount);
      loadColony(seedColony(state.population));
      refreshPhysiologyUI();
    });
  }

  // --- init ---
  resize();
  engine.setGrid();
  fitCamera();
  newColony();
  requestAnimationFrame(loop);
