# Raise the GPU Ceiling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On WebGPU, let the profiler's caps decide the population up to 4,000,000, with tanks up to 40,000.

**Architecture:** Constant changes in sim.js flow through calibrate.js (caps, auto-size range), ui.js (sliders), main.js (link sizing) and share.js (decoder). No GPU engine changes: 4M fits WebGPU's default limits.

**Tech Stack:** Vanilla ES modules, WebGPU, Tweakpane 4.0.5, playwright-cli tests.

**Spec:** docs/superpowers/specs/2026-12-02-raise-gpu-ceiling-design.md

## Global Constraints

- `GPU_MAX_POP = 4000000`; `SPACE_MAX = 40000`; `MIN_ZOOM = 0.008`.
- CPU limit stays 50,000; auto-size budget stays 6 ms; caps budget stays 15 ms.
- Run `node stamp.js` after changing js/ (tests/asset-version.js).
- Tests run against a server of this checkout: `python3 -m http.server 8934` from the repo root.

## Review Focus

- A 4M colony at reach 150 in a 600 tank: caps must refuse it (the budget, not the ceiling, is what protects the device).
- Share link with population 4,000,000 / space 40,000 decodes; 4,000,001 or 40,200 is rejected.
- Randomize motion at 4M picks space ≤ 40,000.
- Phone viewport: a 40,000 tank fits on screen (zoom ≥ MIN_ZOOM).
- Default (unmeasured) cost must not offer past what it did before by much: DEFAULT_COST is cautious.

---

### Task 1: Raise the ceilings

**Files:**
- Modify: `js/sim.js`, `js/calibrate.js`, `js/ui.js`, `js/main.js`, `js/share.js`
- Create: `tests/ceiling.js`
- Modify: `tests/calibrate.js`, `tests/autosize.js` (hard-coded 1M / 20,000)

**Interfaces:**
- Produces: `SPACE_MAX` exported from sim.js; `GPU_MAX_POP` now 4,000,000.

- [ ] **Step 1: Write `tests/ceiling.js`** — plants a strong webgpu cost (`{ perParticle: 1e-7, perCandidate: 3e-9 }`) in `tidepool-autosize-v2`, reloads, and checks:
  - `caps().populationMax > 1000000 && <= 4000000` at space 40,000, reach 15;
  - typing 4,000,000 into Space's neighbor Population after setting space 40,000 reseeds a colony with `n === state.population` and `population > 1000000`;
  - after `stepN(3)` and a frame, `particles()` returns n finite positions inside the tank;
  - decoder accepts a recipe with population 4,000,000 / space 40,000 and rejects 4,000,001 and space 40,200;
  - Space slider max is 40,000 (type 99999 → 40000).
- [ ] **Step 2: Run it** — Expected: FAIL (populationMax capped at 1,000,000; space capped at 20,000).
- [ ] **Step 3: Implement** — constants per Global Constraints; replace every hard-coded 20000 space limit (calibrate `SLIDER.spaceSize.max`, ui slider and randomize clamp, main.js link clamp, share decoder) with `SPACE_MAX`; decoder population limit `GPU_MAX_POP`; `RANGE.webgpu = [20000, GPU_MAX_POP]`; update the sim.js MIN_ZOOM comment.
- [ ] **Step 4: Update `tests/calibrate.js` and `tests/autosize.js`** to the new limits.
- [ ] **Step 5: `node stamp.js`, run tests/ceiling.js** — Expected: PASS. Then the full suite — Expected: all pass.
- [ ] **Step 6: Commit** — "Let the profiler set the GPU population cap, up to 4M"
