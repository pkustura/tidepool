# Two-Sided Settings, Action Bar and Editable Affinities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single control column with an always-visible action bar and two hidable sides of settings, and make each affinity adjustable.

**Architecture:** One Tweakpane pane per section, in two sides inside a `#controls` wrapper. Wide windows show both sides; narrow ones show the same sections as tabs in a bottom sheet. The action bar, tabs and affinity editor are plain HTML. `main.js` keeps affinity edits in recipes.

**Tech Stack:** Vanilla ES modules, Tweakpane 4.0.5. Browser tests run with `playwright-cli run-code`.

**Spec:** `docs/superpowers/specs/2026-12-01-two-sides-ui-design.md`

## Global Constraints

- Work on branch `two-sides-ui`, not `main`. The `device-caps` branch is in progress and will also touch `js/ui.js`; keep the population, reach and space bindings easy to find and named `popBinding`, `reachBinding`, `spaceBinding`.
- No build step or new libraries. Physics, engines, gestures and the share format don't change; `tests/cpu-checksum.js` still hashes to `37ca1076`.
- Settings start closed. Remembered in `localStorage` as `tidepool-settings-open` (`'1'`/`'0'`), with storage access in `try/catch`.
- Sections, in order. Left: Colony, Affinities, Species. Right: Motion, View. Contents, hints and descriptions as in the spec's tables. All fold; only Species starts folded.
- Labels: `Groups`, `Randomize species`, `Randomize motion`, `Reset affinities`, `Settings`. Narrow bar shortens `New colony` to `New`; its accessible name stays `New colony`.
- Narrow layout below 900px. Sheet capped at 55dvh. Bar fits 360px with 44px-tall targets.
- Keep ids `specimenNo`, `genStat`, `popStat`, `frameStat`, `fpsStat`, `engineNote`. `#controls` wraps both sides, so existing `#controls` selectors still work.
- Keep the `suppress` guard, Groups committing on release, and the Population rebuild on engine change. Never refresh a pane holding Mass/Ratio proxies.
- Tests are `async page => {...}` files that wait on `window.__sim.ready` and return `{ pass, checks, ... }`. Serve with `python3 -m http.server 8934`; run with `playwright-cli run-code --filename=tests/<name>.js`. A test that uses a panel control opens settings first.

## Review Focus

1. **History step or New colony while the affinity slider is open.** It must close and never write into the new colony. Task 3.
2. **Groups changed right after editing a cell.** The old entry keeps its edited matrices and sizes. Task 1.
3. **Pressing `H` while a select or number field has focus, or Cmd/Ctrl+H.** Nothing toggles. Task 2.
4. **Window resized across 900px with settings or the slider open.** No stuck or overlapping panels; the slider closes. Task 4.
5. **An edited colony shared, opened and reset.** Reset returns the link's values, not the sharer's originals. Task 1.

---

### Task 1: Affinity edits survive History and Share

**Files:**
- Modify: `js/main.js` (`captureRecipe`, `withLatestTweaks`, `loadSharedFromHash`, `__sim`)
- Test: `tests/affinity-recipes.js`

**Interfaces:**
- Produces: recipes gain in-memory `origNear`, `origFar` (Float32Array copies; not encoded). `resetAffinities(): void` copies them into `rules.near/far` and calls `ui.refreshMatrix()`. `affinitiesEdited(): boolean` compares exactly. Both are on `window.__sim`.

- [ ] **Step 1: Write the failing test.** At 3 groups, paused, write `rules.near[1] = Math.fround(0.37)` and assert, comparing arrays by their uint32 bits:

```js
checks.editedDetected = edited === true;
checks.survivesHistory = bits(afterPrevNext.near) === bits(afterEdit.near);
checks.entryKeepsMatrices = oldEntry.near.length === 9 && oldEntry.near[1] === Math.fround(0.37);  // after groupCount=5 + newColony
checks.sharedHasEdit = decoded.near[1] === Math.fround(0.37);
checks.resetExact = bits(afterReset.near) === bits(original.near) && afterReset.edited === false;
checks.linkIsBaseline = bits(openedThenEditedThenReset.near) === bits(decoded.near);
```

Also, for each engine: edit a cell, step 10, and check `rules.near` changed at one index only, population is unchanged, and particle positions differ from the same seeded colony stepped without the edit.

- [ ] **Step 2: Run it.** Expected: FAIL (`resetAffinities` missing, edit lost).
- [ ] **Step 3: Implement.** `captureRecipe` copies the matrices into `origNear/origFar` too; `withLatestTweaks` adds copies of `rules.near/far` and leaves the originals alone; a recipe from a link gets originals copied from its own matrices. Update the comment that says matrices are never re-captured: `groupCount` and `ruleMode` still aren't, and why.
- [ ] **Step 4: Run** `affinity-recipes`, `history`, `share`, `cpu-checksum`. Expected: `pass: true` for each.
- [ ] **Step 5: Commit** "Keep affinity edits in history and share links".

### Task 2: Action bar and two sides

**Files:**
- Modify: `index.html`, `js/ui.js`
- Test: create `tests/settings.js`; update `history`, `share`, `stir`, `autosize`, `randomize`, `theme` (if needed)

**Interfaces:**
- Produces: `#actionBar` with buttons `#btnPrev`, `#btnNew`, `#btnNext`, `#btnPause`, `#btnScatter`, `#stirToggle`, `#btnShare`, `#btnSettings`; sections `.section[data-section="colony|affinities|species|motion|view"]`; `body.settings-open`. `buildUI` still returns `refreshMatrix, refreshPhysiology, refreshDynamics, refreshRecipe, setHistory, flashShare, setReadout, setEngine, setEngineAvailability`, and gains `setSettingsOpen(open: boolean)`.

- [ ] **Step 1: Write the failing test** at 1280×800 and 900×700, storage cleared:

```js
checks.closedFirst = !first.open && first.expanded === 'false' && first.sidesVisible === 0;
checks.buttonOpens = opened.open && opened.expanded === 'true' && opened.sidesVisible === 2;
checks.remembered = reloaded.open === true;
checks.hToggles = afterH.open === false;
checks.hIgnoredInField = afterHInSelect.open === true && afterHWithMeta.open === true;
checks.noOverlap = rects.every(side => side.bottom <= bar.top);   // both sizes, all sections unfolded
checks.cameraStill = JSON.stringify(cameraBefore) === JSON.stringify(cameraAfter);
checks.order = left.join() === 'colony,affinities,species' && right.join() === 'motion,view';
```

- [ ] **Step 2: Run it.** Expected: FAIL (no `#btnSettings`).
- [ ] **Step 3: Implement.** Build one untitled Pane per section under its own heading button (`aria-expanded`) and description. Hints are a second line under the label. Randomize motion refreshes only the Motion pane. The bar replaces the pane buttons, the Stir checkbox and `#controlsToggle`; `setHistory` disables `#btnPrev/#btnNext`; `flashShare` changes `#btnShare`. Remove `.readout` and put the stats in View, keeping the ids.
- [ ] **Step 4: Update the existing tests.** Use the bar's ids. `randomize` clicks `Randomize motion`. The Groups row label is `Groups`. `stir` checks that `#stirToggle` flips `state.stirEnabled`, `aria-pressed` and the cursor. Don't loosen any behavior check.
- [ ] **Step 5: Run** every file in `tests/`. Expected: `pass: true`, except `no-page-zoom`, which Task 4 updates; any other failure must also fail on `main`.
- [ ] **Step 6: Commit** "Move controls into an action bar and two sides of settings".

### Task 3: Affinity editor

**Files:**
- Create: `js/affinities.js`; Test: `tests/affinity-editor.js`
- Modify: `js/ui.js` (remove the grid code), `index.html` (popover styles), `js/main.js` (`onResetAffinities`, `affinitiesEdited` handlers)

**Interfaces:**
- Consumes: `resetAffinities`, `affinitiesEdited` from Task 1.
- Produces: `createAffinities({ nearEl, farEl, stageEl, resetBtn, isEdited, onReset }): { render(): void, close(): void }`. Cells are `button.cell[data-band="near|far"][data-index]`; the popover is `#affinityPopover` with `input[type=range]`.

- [ ] **Step 1: Write the failing test**, paused, 3 groups, settings open:

```js
checks.tooltip = /^Near: how cyan responds to magenta, [+−]\d\.\d\d$/.test(tooltipText);   // cell index 1, on hover and on focus
checks.opens = popover.visible && popover.min === '-1' && popover.max === '1' && popover.step === '0.01';
checks.writesOne = changedIndices.join() === '1' && near[1] === Math.fround(0.5) && farUnchanged;
checks.noReseed = generationKept && particlesUnchanged;
checks.recolors = cellColorBefore !== cellColorAfter;
checks.oneAtATime = popoverCount === 1;          // after clicking a far cell
checks.escapeReturnsFocus = !popoverVisible && document.activeElement.dataset.index === '1';
checks.insideViewport = popoverRects.every(r => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight);  // every cell at 6 groups
checks.closesOnNew = !popoverVisibleAfterNext && !popoverVisibleAfterNewColony;
checks.resetState = disabledBefore === true && disabledAfterEdit === false && disabledAfterReset === true;
```

- [ ] **Step 2: Run it.** Expected: FAIL (no `button.cell`).
- [ ] **Step 3: Implement.** Mount the tooltip and popover on `.stage`, outside the sides (`backdrop-filter` and scrolling would clip them). Values show two decimals, with `+` or `−`. Ends read "repels" and "attracts". `render()` closes the popover. An outside pointerdown closes it, as does scrolling its side. Slider changes update one cell, not the whole grid.
- [ ] **Step 4: Run** `affinity-editor`, `affinity-recipes`, `settings`, `history`. Expected: `pass: true`.
- [ ] **Step 5: Commit** "Edit affinities with a revealed slider".

### Task 4: Phones and narrow windows

**Files:**
- Modify: `index.html`, `js/ui.js`
- Test: create `tests/narrow.js`; update `tests/no-page-zoom.js`

**Interfaces:**
- Consumes: sections, `body.settings-open` and `createAffinities().close()` from Tasks 2 and 3.
- Produces: `#sectionTabs` (`role="tablist"`) with `button[role=tab][data-tab=<section>]`; `#sheetActions` holding Pause and Scatter buttons.

- [ ] **Step 1: Write the failing test** at 390×844 and 360×740:

```js
checks.barFits = bar.left >= 0 && bar.right <= innerWidth && buttons.every(b => b.height >= 44 && !b.clipped);
checks.barButtons = visibleIds.join() === 'btnPrev,btnNew,btnNext,stirToggle,btnShare,btnSettings';
checks.everySection = ['colony','affinities','species','motion','view'].every(s => shownAfterTab[s].join() === s);
checks.sheetCap = sheet.height <= innerHeight * 0.55 + 1;
checks.sheetAboveBar = sheet.bottom <= bar.top;
checks.actionsWork = pausedAfterTap === true && scatterMovedParticles;
checks.affinityTap = popoverVisible && popoverInsideViewport;
checks.resize = popoverClosedOnCross && sidesAt1280 === 2 && tabsHiddenAt1280;   // resized 390 -> 1280 -> 390
```

- [ ] **Step 2: Run it.** Expected: FAIL (no `#sectionTabs`).
- [ ] **Step 3: Implement.** Use `matchMedia('(max-width: 899.98px)')` and its change event in place of every 620px check, in CSS and `ui.js` alike. In the sheet the section headings don't fold; tabs replace them, with arrow-key movement. Pause and Scatter in the sheet share handlers with the bar, and Pause's label stays in step in both. Cells are at least 32px.
- [ ] **Step 4: Update `no-page-zoom`.** Open settings, choose the Species tab at 6 groups with Mass and Ratio unfolded, and scroll the sheet.
- [ ] **Step 5: Run** every file in `tests/`, with `no-page-zoom` under `--device="iPhone 15"`. Expected: `pass: true`; any failure must also fail on `main`.
- [ ] **Step 6: Commit** "Show settings as tabs in a sheet on narrow windows", then look at screenshots at 1280×800 (closed and open) and 390×844 (closed and open), in dark and light, and fix visible overlap or clipping.
