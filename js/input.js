import { state, pointer, MIN_ZOOM, MAX_ZOOM, clamp } from './sim.js';
import { camera, view, screenToWorld } from './camera.js';

// Drag, wheel zoom, stir and touch gestures. Listeners sit on the canvas
// layer so they work whichever canvas is showing. A drag pans, or stirs when
// state.stirEnabled is on; on desktop, Shift flips that for one drag. Two
// fingers always pan and pinch-zoom. Returns { refreshCursor } for when the
// Stir toggle changes.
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
  // A drag's mode is decided once, at pointerdown, so it can't switch
  // mid-gesture.
  let dragMode = null; // 'pan' | 'stir'
  const dragLast = { x:0, y:0 };
  let shiftHeld = false;
  const idleCursor = () => (state.stirEnabled !== shiftHeld) ? 'crosshair' : 'grab';
  function refreshCursor(){ if (!dragMode) layer.style.cursor = idleCursor(); }

  // --- touch gestures ---
  // One finger pans or stirs per the Stir toggle; two fingers pan and
  // pinch-zoom like a map. Once a gesture has used two fingers it stays a
  // camera gesture until every finger lifts, so lifting one finger mid-pinch
  // can't start a pan jump or a stir under the other.
  const touches = new Map(); // pointerId -> {x, y} in canvas CSS px
  let touchCamera = false;
  let touchStir = false;     // this one-finger gesture stirs (else pans)
  let pinchLast = null;      // {mx, my, dist} as of the previous move
  let panLast = null;        // one-finger pan: previous position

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
      touchStir = state.stirEnabled;
      if (touchStir) stirAt(s); else panLast = s;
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
    if (!touchCamera){
      if (touchStir){ stirAt(s); return; }
      if (panLast){
        camera.cx -= (s.x - panLast.x)/camera.zoom;
        camera.cy -= (s.y - panLast.y)/camera.zoom;
      }
      panLast = s;
      return;
    }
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
      panLast = null;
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
    if (state.stirEnabled !== e.shiftKey){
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
    layer.style.cursor = idleCursor();
  }
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);
  layer.addEventListener('contextmenu', (e) => { e.preventDefault(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift'){ shiftHeld = true; refreshCursor(); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift'){ shiftHeld = false; refreshCursor(); }
  });
  refreshCursor();
  return { refreshCursor };
}
