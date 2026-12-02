// Share links: a colony recipe packed into the URL hash (#c=<code>), so a
// link reproduces the colony's rules exactly. No DOM; main.js reads the hash
// and applies the result. The hash never reaches a server, so this works on
// static hosting.
//
// Format (little-endian), base64url without padding:
//   u8 version (1) | u8 groupCount (1-MAX_GROUPS) | u8 ruleMode index | u16 specimenNo
//   u32 population | u16 spaceSize | u8 reach | f32 momentum
//   f32 near[g*g] | f32 far[g*g] | f32 mass[g] | f32 weight[g]
//   u32 FNV-1a checksum of everything before it
// The checksum rejects mistyped or truncated links instead of loading a
// slightly different colony. Matrices are exact 32-bit floats.
import { RULE_MODE_KEYS, MAX_GROUPS, GPU_MAX_POP, SPACE_MAX, MASS_MIN, MASS_MAX, WEIGHT_MIN, WEIGHT_MAX } from './sim.js';

const VERSION = 1;
const HEADER = 16;   // bytes before the float arrays

function fnv1a(bytes){
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++){ h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
function toBase64Url(bytes){
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(code){
  if (!/^[A-Za-z0-9_-]*$/.test(code)) return null;
  try {
    const s = atob(code.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((code.length + 3) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch { return null; }
}

export function encodeRecipe(r){
  const g = r.groupCount;
  const floats = 2 * g * g + 2 * g;
  const bytes = new Uint8Array(HEADER + floats * 4 + 4);
  const v = new DataView(bytes.buffer);
  v.setUint8(0, VERSION);
  v.setUint8(1, g);
  v.setUint8(2, Math.max(0, RULE_MODE_KEYS.indexOf(r.ruleMode)));
  v.setUint16(3, r.specimenNo, true);
  v.setUint32(5, r.population, true);
  v.setUint16(9, r.spaceSize, true);
  v.setUint8(11, r.reach);
  v.setFloat32(12, r.momentum, true);
  let o = HEADER;
  for (const arr of [r.near, r.far, r.mass, r.weight]){
    for (let i = 0; i < arr.length; i++){ v.setFloat32(o, arr[i], true); o += 4; }
  }
  v.setUint32(o, fnv1a(bytes.subarray(0, o)), true);
  return toBase64Url(bytes);
}

// Returns a recipe, or null for anything malformed, corrupted, out of range
// or from an unknown version.
export function decodeRecipe(code){
  const bytes = typeof code === 'string' ? fromBase64Url(code) : null;
  if (!bytes || bytes.length < HEADER + 4) return null;
  const v = new DataView(bytes.buffer);
  const g = v.getUint8(1);
  if (v.getUint8(0) !== VERSION || g < 1 || g > MAX_GROUPS) return null;
  const end = HEADER + (2 * g * g + 2 * g) * 4;
  if (bytes.length !== end + 4) return null;
  if (v.getUint32(end, true) !== fnv1a(bytes.subarray(0, end))) return null;
  const mode = RULE_MODE_KEYS[v.getUint8(2)];
  const population = v.getUint32(5, true), spaceSize = v.getUint16(9, true), reach = v.getUint8(11);
  const momentum = v.getFloat32(12, true);
  const inRange = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;
  if (!mode || !inRange(population, 200, GPU_MAX_POP) || !inRange(spaceSize, 600, SPACE_MAX)
    || !inRange(reach, 15, 150) || !inRange(momentum, 0.5 - 1e-6, 0.99 + 1e-6)) return null;
  let o = HEADER;
  const take = (n) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++){ a[i] = v.getFloat32(o, true); o += 4; }
    return a;
  };
  const near = take(g * g), far = take(g * g), mass = take(g), weight = take(g);
  // Only values the app itself can produce: the checksum stops typos, this
  // stops crafted links (e.g. a near-zero mass) from wrecking the sim.
  const EPS = 1e-6;
  const within = (a, lo, hi) => a.every((x) => Number.isFinite(x) && x >= lo - EPS && x <= hi + EPS);
  if (!within(near, -1, 1) || !within(far, -1, 1) || !within(mass, MASS_MIN, MASS_MAX)
    || !within(weight, WEIGHT_MIN, WEIGHT_MAX)) return null;
  return { specimenNo: v.getUint16(3, true), ruleMode: mode, groupCount: g,
    near, far, mass, weight, population, spaceSize, reach, momentum };
}
