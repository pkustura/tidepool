# Two-sided settings, action bar and editable affinities: design

Date: 2026-12-01. Status: approved by Philip 2026-12-01.

## Intent

Make the controls easier to navigate than one large sidebar (a bottom sheet on phones). Desktop comes first. The UI should explain itself, put the most interesting controls near the top without breaking categories, and leave room for advanced options later. Affinities should become adjustable.

**Decided by Philip**
- Option A for layout. Read here as two sides of settings on desktop, hidable and closed by default; Philip approved this reading.
- A minimal resting look: a bottom bar for making random colonies and sharing, plus a button that brings out all the settings.
- Each affinity is edited with a slider that is revealed on demand, with a tooltip.
- Mobile accommodation of affinity editing is to be worked out; it doesn't hold up desktop.

Everything else below is a **proposal** made in this design.

## Goals, non-goals, anti-goals

- **Goals:** common actions in one click; every setting visible together while tweaking; nothing but the tag and bar while watching.
- **Non-goals:** the future advanced options themselves; drag-on-cell editing; changes to physics, engines, gestures or the share format.
- **Anti-goals:** a resting view more cluttered than today's; controls whose effect needs outside explanation; affinity edits silently lost by History or Share.

## Approaches

| Layout | Trade-off | Outcome |
|---|---|---|
| Two sides | Everything at once while tweaking; covers both edges | **Chosen**, closed by default to keep the minimal look |
| Rail and drawer | More of the pool visible; can't compare categories | Not chosen |
| Bottom dock | Closest to phones; panel covers the middle of the pool | Not chosen |

| Affinity editing | Trade-off | Outcome |
|---|---|---|
| Revealed slider | Clear and works by touch; one extra click | **Chosen** |
| Drag on a cell | Faster; hard to discover, cells too small for fingers | Not chosen |

## Desktop layout

```
 Tidepool · 0001                          ┌ Motion ────┐
┌ Colony ────┐                            ├ View ──────┤
├ Affinities ┤          colony            └────────────┘
├ Species ───┤
└────────────┘
     ◀ [New colony] ▶ │ Pause Scatter Stir │ Share │ Settings
```

- **Resting state:** tag and action bar only.
- **Settings** (or `H`) opens and closes both sides together. `H` is ignored while typing in a field or with a modifier key held. The button exposes `aria-expanded`. The open/closed choice is remembered per browser, closed the first time.
- The sides stop above the bar, so the two never overlap. Each side scrolls on its own.
- Opening the sides doesn't resize the canvas or move the camera.
- **Stats** move into View, so nothing sits bottom-left and they no longer show while watching.

**Contents, in order.** Each section has a heading, a one-line description, and folds. New advanced options go in a folded group at the end of their section.

| Side | Section | Controls |
|---|---|---|
| Left | Colony: what lives in this pool | Regime, Groups, Population, Specimen (history list) |
| Left | Affinities: who chases whom, and who flees | Near and far grids, legend, Reset affinities |
| Left | Species: weight and share of each | Mass, Ratio, Randomize species |
| Right | Motion: how it moves | Reach, Momentum, Speed, Space, Stir strength, Randomize motion |
| Right | View: how it looks and runs | Trail, Theme, Engine (and its unavailable note), Fit to device, stats |

Hints go under names that aren't self-evident: Regime "How affinities are chosen", Reach "How far they sense", Momentum "How long they coast", Space "Size of the pool", Trail "Length of the glow". "Group" becomes "Groups".

Species starts folded: at 6 groups it is 12 sliders. The history list sits in Colony rather than opening from the tag, as floated earlier: it stays with related controls and needs no new widget.

## Action bar

Previous and Next disable at the ends of history. Pause reads "Resume" while paused. Stir shows its pressed state, replacing both the old checkbox and the phone-only button. Share keeps today's behavior (system share sheet where available, otherwise copy and flash "Copied").

## Affinity editing

- Cells become buttons, reachable by keyboard.
- **Tooltip** on hover or focus: "Near: how cyan responds to magenta, +0.42". Rows respond to columns (`rules.near[row * count + col]`).
- **Click** reveals one slider in a small popover by that cell: −1 to +1, step 0.01, ends labelled "repels" and "attracts". Same sentence and live value above it. One popover at a time. It stays inside the viewport and isn't clipped by the scrolling side.
- Escape, a click elsewhere, or the same cell closes it, returning focus to the cell. So does anything that rebuilds the grid (new colony, history step, group change).
- Dragging writes to the live rules array and recolors the cell. No reseed is needed: both engines read the values every step (`gpu-engine.js` uploads them per step; `cpu-engine.js` reads them directly).
- **Reset affinities** restores the colony's originals; it is disabled when nothing differs.

**History and Share.** Today `withLatestTweaks` deliberately leaves the matrices out. It will include near and far. This is safe when Groups or Regime changes: those write the *next* colony's `groupCount` and `ruleMode` into state, while `rules.near/far` still hold the current colony's arrays. `groupCount` and `ruleMode` stay uncaptured, as now.

Each history entry also keeps its original near and far in memory for Reset. The originals aren't encoded: a colony opened from a link treats the link's values as its originals. Slider range equals the range links accept, so the share format is unchanged. Edited values become Float32 on write, so tests compare exact bits.

## Phones and narrow windows

Below 900px wide (today's threshold is 620px), where two sides would crowd the pool, the same sections appear in one bottom sheet, with a tab per section and one section shown at a time. The sheet keeps its 55dvh cap and internal scrolling.

Bar: ◀, New, ▶, Stir, Share, Settings. Pause and Scatter sit at the top of the sheet. It must fit 360px wide with 44px-tall targets.

Affinity cells are larger in the sheet, and a tap opens the same popover. Philip judges that on a phone after desktop lands; refining it is a follow-up.

## Code

- Keep Tweakpane, with one pane per section rather than one for everything. The same section elements serve both layouts; CSS and a tab switch decide what shows. The bar, tabs and affinity editor are plain HTML. The popover is mounted on the stage, outside the sides: their `backdrop-filter` and scrolling would otherwise clip it.
- Move the affinity grid and popover from `ui.js` into `js/affinities.js`. `buildUI` keeps its current returned API.
- Refresh only the bindings or pane that changed. Refreshing the Mass/Ratio proxies can overwrite live values, as existing comments warn.
- Existing traps to keep: the `suppress` guard, Groups committing on release, the Population binding rebuilt on engine change.

## Testing

- Settings start closed, so any test that clicks or drags a panel control (Fit to device, Groups, Randomize) opens them first.
- Keep the ids `specimenNo`, `genStat`, `popStat`, `frameStat` and `fpsStat`; `ui-switch` reads them.
- `randomize` matches "Randomize motion" in full: `.first()` on "Randomize" would hit the species button.
- `no-page-zoom` opens the Species tab at 6 groups with everything unfolded, so the sheet has something to scroll.
- Update tests that locate old labels or markup: `history`, `share`, `stir`, `autosize`, `randomize`, `no-page-zoom`. Behavior they check must not weaken.
- New: settings closed on first load, toggle by button and `H`, remembered on reload, `H` ignored in fields.
- New: at 1280×800 and 900×700 with sides open, the bar and sides don't overlap; at 390×844 and 360×740 the bar fits and every section is reachable.
- New: editing a cell changes only that value, on both engines without a reseed; Reset restores exact bits; edits survive Previous/Next and a share link; a Groups change doesn't mix matrices; entries' matrix sizes match their group counts.

## Left to the builder

Spacing, popover placement, fold styling and icons, within the existing palette and typefaces.
