import { pointer, MIN_ZOOM, MAX_ZOOM, clamp } from './sim.js';
import { camera, view, screenToWorld } from './camera.js';

// Mouse pan, wheel zoom, shift-drag stir and touch gestures. Listeners sit on
// the canvas layer so they work whichever canvas is showing.
export function attachInput(layer){
  // Never let the browser zoom the page itself. iOS Safari fires its own
  // gesture events for pinches (and ignores user-scalable=no), and desktop
  // trackpad pinches arrive as ctrl+wheel; the app's own zoom lives in the
  // layer's handlers below, so cancelling the page-level default is safe.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']){
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

  function pointerPos(e){
    const r = layer.getBoundingClientRect();
    const sx = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    const sy = (e.touches ? e.touches[0].clientY : e.clientY) - r.top;
    return screenToWorld(sx, sy);
  }
  layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = layer.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const { x: wx, y: wy } = screenToWorld(sx, sy);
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
    const r = layer.getBoundingClientRect();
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

  layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch'){ touchDown(e); return; }
    const r = layer.getBoundingClientRect();
    dragLast.x = e.clientX - r.left;
    dragLast.y = e.clientY - r.top;
    if (e.shiftKey){
      dragMode = 'stir';
      pointer.active = true;
      const p = pointerPos(e); pointer.x = p.x; pointer.y = p.y;
      layer.style.cursor = 'crosshair';
    } else {
      dragMode = 'pan';
      layer.style.cursor = 'grabbing';
    }
  });
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch'){ touchMove(e); return; }
    if (!dragMode) return;
    const r = layer.getBoundingClientRect();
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
    layer.style.cursor = 'grab';
  }
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);
  layer.addEventListener('contextmenu', (e) => { e.preventDefault(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && !dragMode) layer.style.cursor = 'crosshair';
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && !dragMode) layer.style.cursor = 'grab';
  });
}
