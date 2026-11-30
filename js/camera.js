// Camera and viewport. The camera maps a window of world space onto the
// canvas, so "Space" can grow the tank independently of screen size.
import { world, MIN_ZOOM, MAX_ZOOM, STIR_RADIUS_PX, clamp } from './sim.js';

export const camera = { cx: world.w/2, cy: world.h/2, zoom: 1 };

// Canvas size in CSS px, and the device pixel ratio (capped at 2).
// main.js keeps w and h current from a ResizeObserver.
export const view = {
  w: 0,
  h: 0,
  dpr: Math.max(1, Math.min(2, window.devicePixelRatio || 1))
};

export function fitCamera(){
  camera.cx = world.w/2;
  camera.cy = world.h/2;
  const pad = 40;
  camera.zoom = clamp(Math.min((view.w-pad)/world.w, (view.h-pad)/world.h), MIN_ZOOM, MAX_ZOOM);
}

// Screen (canvas CSS px) -> world space, so stir math stays in the same
// coordinates as particle positions regardless of pan/zoom.
export function screenToWorld(sx, sy){
  return { x: camera.cx + (sx - view.w/2)/camera.zoom, y: camera.cy + (sy - view.h/2)/camera.zoom };
}

// The stir area's radius in world units at the current zoom.
export function stirRadius(){ return STIR_RADIUS_PX / camera.zoom; }
