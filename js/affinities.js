// The affinity grids and their editor. Each cell is a button: hover or focus
// explains it, a click reveals one slider for that value. Edits go straight
// into the colony's near/far arrays (getRules), which both engines read on
// every step.
//
// The tooltip and slider live on the stage, outside the settings sides, whose
// scrolling would clip them.
import { state, PALETTE } from './sim.js';

const GAP = 8;   // px between a cell and its tooltip or slider

function formatValue(v){
  return (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2);
}

function cellColor(v){
  const base = v >= 0 ? 'var(--attract)' : 'var(--repel)';
  return `color-mix(in srgb, ${base} ${Math.round(Math.min(1, Math.abs(v))*85+8)}%, var(--surface-2))`;
}

export function createAffinities({ nearEl, farEl, stageEl, resetBtn, getRules, isEdited, onReset }){
  const tip = document.createElement('div');
  tip.id = 'affinityTip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;

  const pop = document.createElement('div');
  pop.id = 'affinityPopover';
  pop.setAttribute('role', 'dialog');
  pop.hidden = true;
  pop.innerHTML = `
    <div class="aff-head"><span class="aff-what"></span><output></output></div>
    <input type="range" min="-1" max="1" step="0.01">
    <div class="aff-ends"><span>repels</span><span>attracts</span></div>`;
  const what = pop.querySelector('.aff-what');
  const output = pop.querySelector('output');
  const slider = pop.querySelector('input');
  stageEl.append(tip, pop);

  let anchor = null;   // the cell being edited

  const index = (cell) => Number(cell.dataset.index);
  const valueOf = (cell) => getRules()[cell.dataset.band][index(cell)];
  function describe(cell){
    const count = state.groupCount, i = index(cell);
    const band = cell.dataset.band === 'near' ? 'Near' : 'Far';
    // Rows respond to columns.
    return `${band}: how ${PALETTE[Math.floor(i / count)].name} responds to ${PALETTE[i % count].name}`;
  }
  const label = (cell) => `${describe(cell)}, ${formatValue(valueOf(cell))}`;

  // Below the cell, or above when there's no room, always inside the window.
  function place(el, cell){
    const c = cell.getBoundingClientRect(), s = stageEl.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = Math.min(Math.max(GAP, c.left + c.width/2 - w/2), s.width - w - GAP);
    let top = c.bottom + GAP;
    if (top + h > s.height - GAP) top = Math.max(GAP, c.top - GAP - h);
    el.style.left = `${left - s.left}px`;
    el.style.top = `${top - s.top}px`;
  }

  function showTip(cell){
    if (cell === anchor) return;
    tip.textContent = label(cell);
    tip.hidden = false;
    place(tip, cell);
  }
  function hideTip(){ tip.hidden = true; }

  function syncReset(){ resetBtn.disabled = !isEdited(); }
  function paint(cell){
    cell.style.background = cellColor(valueOf(cell));
    cell.setAttribute('aria-label', label(cell));
  }
  function syncSlider(){
    const v = valueOf(anchor);
    output.textContent = formatValue(v);
    slider.setAttribute('aria-valuetext', `${formatValue(v)}, ${v < 0 ? 'repels' : 'attracts'}`);
  }

  function open(cell){
    close();
    anchor = cell;
    cell.classList.add('editing');
    what.textContent = describe(cell);
    pop.setAttribute('aria-label', describe(cell));
    slider.setAttribute('aria-label', describe(cell));
    slider.value = String(valueOf(cell));
    syncSlider();
    pop.hidden = false;
    place(pop, cell);
    slider.focus({ preventScroll: true });
  }
  function close({ refocus = false } = {}){
    hideTip();
    if (!anchor) return;
    const cell = anchor;
    anchor = null;
    cell.classList.remove('editing');
    pop.hidden = true;
    if (refocus) cell.focus({ preventScroll: true });
  }

  slider.addEventListener('input', () => {
    if (!anchor) return;
    getRules()[anchor.dataset.band][index(anchor)] = Number(slider.value);
    paint(anchor);
    syncSlider();
    syncReset();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && anchor) close({ refocus: true });
  });
  // Tabbing out of the slider closes it. Clicking its own text focuses
  // nothing (no relatedTarget), which doesn't.
  pop.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (to && !pop.contains(to) && !to.closest('button.cell')) close();
  });
  window.addEventListener('pointerdown', (e) => {
    if (!anchor || !(e.target instanceof Element)) return;
    if (!pop.contains(e.target) && !e.target.closest('button.cell')) close();
  }, true);
  window.addEventListener('resize', () => {
    hideTip();
    if (!anchor) return;
    if (anchor.getClientRects().length) place(pop, anchor); else close();
  });
  // The cell moves away from its slider when its side scrolls.
  document.addEventListener('scroll', (e) => {
    if (e.target instanceof Element && e.target.contains(anchor)) close();
    hideTip();
  }, true);
  resetBtn.addEventListener('click', onReset);

  function renderGrid(container, band){
    const count = state.groupCount;
    container.innerHTML = '';
    container.className = 'grid';
    container.style.gridTemplateColumns = `9px repeat(${count}, var(--cell))`;
    const dot = (g) => {
      const el = document.createElement('span');
      el.className = 'dot';
      el.style.background = PALETTE[g].hex;
      return el;
    };
    container.append(document.createElement('div'));
    for (let c = 0; c < count; c++) container.append(dot(c));
    for (let r = 0; r < count; r++){
      container.append(dot(r));
      for (let c = 0; c < count; c++){
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'cell';
        cell.dataset.band = band;
        cell.dataset.index = String(r * count + c);
        paint(cell);
        cell.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') showTip(cell); });
        cell.addEventListener('pointerleave', hideTip);
        cell.addEventListener('focus', () => showTip(cell));
        cell.addEventListener('blur', hideTip);
        cell.addEventListener('click', () => {
          if (cell === anchor) close({ refocus: true }); else open(cell);
        });
        container.append(cell);
      }
    }
  }

  // Rebuilds both grids, so whatever was being edited is gone.
  function render(){
    close();
    renderGrid(nearEl, 'near');
    renderGrid(farEl, 'far');
    syncReset();
  }

  return { render, close };
}
