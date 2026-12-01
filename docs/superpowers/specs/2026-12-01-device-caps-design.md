# Device caps for population, space and reach: short design

Date: 2026-12-01

Points marked **(call)** are Claude's decisions, not Philip's. Each is easy to change.

## Intent

Philip: "I wanted to suggest the population is capped per device by the profiler, but this depends on the space (how densely packed) and the reach (how many particles are in range). Which sliders get capped based off of which others can vary, but I want to set a balanced cap for all 3 per device according to the profiler's tests."

Today the sliders have the same hard ranges on every device, and the profiler predicts step time from population alone.

## Measurements

Apple M3 Pro, macOS, headless Chrome 158 driven by Playwright. WebGPU ran on the real GPU (adapter `apple metal-3`), not a software one. **One machine; no phone or integrated PC GPU has been measured.** The numbers come from `bench-grid.js` (population × space × reach grid), `bench-rules.js` (effect of a colony's rules) and `bench-caps.js` (colonies at the caps). The fits were done offline.

**Contention.** Another branch's browser tests, and a tab running the simulation, shared the machine. The same seeded configurations were timed in three runs. CPU: medians agree to 1%, and the fresh-colony control never differed by more than 5%. WebGPU: medians agree to 3%, but about one row in ten of a single pass reads 1.3 to 1.9 times high. The fits below use the minimum of three shuffled, interleaved passes. One `bench-caps` row (1,000,000 / 17,800 / reach 15) was visibly hit in run 1 (neutral 3.37 ms against 2.10 ms in run 2).

**What sets the cost.** Step time is a cost per particle plus a cost per *candidate*: a particle the 3×3 cell scan has to look at.

`ms = N × (a + b × candidates)`

Cell size is `max(20, reach, space / 512)`, so candidates depend on the cell, not on reach alone. Seeding fills the middle 80% of the tank, and windows near the edge of that square hang over it. With L = 0.8 × space and w = 3 × cell, the expected count is `N × (w/L × (1 − w/4L))²`. Against 327 counted colonies its median error is 1.7% (p90 8%); the plain density formula's is 4.5% (p90 22%, up to 58% high in small tanks).

Fit error on freshly seeded colonies (min of 3 passes; rows between 2 and 30 ms, which is where caps bind):

| Model | CPU median / p90 / range | WebGPU median / p90 / range |
|---|---|---|
| Population only (today) | 68% / 92% / −94..82% | 74% / 96% / −97..48% |
| a·N + b·candidates | 14% / 22% / −24..23% | 10% / 23% / −23..30% |
| plus fixed and per-cell terms | 14% / 24% / −26..24% | 7% / 20% / −26..10% |

The extra terms buy little, so they are left out. Fitted on one set of rules: CPU a = 8.2e-5, b = 2.1e-6 ms; WebGPU a = 1.3e-6, b = 2.3e-8 ms.

**The rules matter, and today's probe ignores that.** With seed 1 instead of seed 2 (different random rules), fresh CPU steps took 1.06 to 1.63 times as long for the same candidate count; fitting the faster of the two seeds gives a CPU b of 1.4e-6, fitting seed 1 alone gives 2.1e-6. The old probe ran on whatever rules the first colony happened to have, and whatever reach was set, and cached the result for good. With all affinities zero, repeated timings stay within 8% on CPU.

**Clumping breaks the fresh model.** On settled colonies the fit's p90 error rises to about 50%. Over 48 colonies (1 to 6 groups, both regimes), a settled step costs a median of 1.38 times a neutral fresh one (p90 2.4, worst 4.4; timed twice, minimum taken). No probe can know this in advance, so it is a fixed allowance in the budget.

## Approaches

**Cap policy**

1. **One shared budget; each slider's limit depends on the other two. Chosen by Philip (2026-12-01).** Any affordable combination is allowed: a huge sparse colony, or a small one with long reach. Trade-off: a slider's range moves while you drag another one.
2. **A fixed box per device:** one population maximum, one reach maximum and one space minimum that are affordable together. Simplest to explain, and the sliders never move. Rejected because the corner has to be cheap, so it forbids most affordable colonies. Worked example, CPU here: 23,000 particles at the target density fill the budget at reach 50, so a box with that corner (space at least 2,800) rules out 2,000 particles at reach 150 in a 600 tank (5.3 ms) and 50,000 in a 6,000 tank (5.9 ms).
3. **Let the last slider win and push the others.** Rejected: pushing Population reseeds the colony mid-drag.
4. **Priority order** (population first, reach pays). Rejected as unbalanced.

**When a move would push another slider past its cap:** it can't. A slider stops where the *current* values of the other two leave it (the maximum shrinks, or for Space the minimum rises). Nothing is refused, clamped behind your back or reseeded.

## Design

**Probe.** Same throwaway colony as before (100,000 on WebGPU, 20,000 on CPU, target density), timed at reach 15.5 and 60.5 with zeroed affinities. Two timings give a and b. The reaches are ones the user cannot set, so the probe can tell its own from a change made meanwhile. Each timing lasts at least 25 ms, for browsers with a 1 ms clock. Measured wall time here: 63 to 70 ms on WebGPU, 131 to 151 ms on CPU. Any interruption (device loss, engine switch, new colony, moved Reach or Space slider) discards the measurement. A slower device takes proportionally longer: the CPU probe is 11 steps or more at each reach. The CPU probe runs in one task, so the page doesn't respond until it's done (as before, but longer: two reaches instead of one).

**Budget.** A *settled* step may take 15 ms, so about one step per 60 fps frame. Philip accepts busy colonies dropping below 60 fps (2026-12-01); the figures are Claude's **(call)**. With the 0.8 safety factor and a 1.5 clumping allowance, a fresh step may take 8 ms. Auto-size keeps its own 6 ms × 0.8, so there is room above the starting colony. The budget is never below the cost of the smallest auto-sized colony (10,000 CPU / 20,000 WebGPU, reach 35), so a very slow device still gets its starting colony.

**Balance (call).** The three sliders share the budget with no priority: asking for more work with any one tightens the other two. Space is limited from below, since a smaller tank is denser. On this machine's GPU, 282,000 particles in 9,400 at reach 35 (the auto-sized colony) leave reach up to 150, population up to 999,000 or space down to 2,000; at 1,000,000 particles in the same tank, reach stops at 40.

**Bringing outside settings within the caps.** `fitToCaps` keeps density and reach, which give a colony its character, and shrinks the colony: fewer particles in a smaller tank. Only if the smallest tank is still too crowded does it thin the colony out, and only then shorten reach **(call)**.

- **History.** Entries are fitted when restored. As with today's CPU clamp, leaving that colony saves the fitted size over the entry, so a big entry visited on CPU comes back smaller on WebGPU **(call)**. Restores used to clamp to 50,000 on CPU and keep the tank; now the density is kept.
- **Shared links.** Unchanged target (this device's population at the sharer's density), then fitted.
- **Randomize.** Population stays. Space grows if it has to, and reach is rescaled into the allowed range, so rolls spread out instead of piling up at the limit.
- **Settings written by code** (`__sim.state` in tests and benchmarks) are not judged. The limits stretch to include them, because Tweakpane would otherwise rewrite the value on its next refresh. So `newColony`, `applyDynamics` and `setEngine` enforce nothing.

**Engine switch and device loss.** Panel switches and a lost device are followed by `settleEngine`: if this device never measured that engine, probe it once, then fit the colony. Until then, and if the probe fails, the default costs apply (2.5e-4 / 1e-5 CPU, 5e-6 / 1e-7 WebGPU; about four times slower than the M3 Pro) **(call, not measured on a slow device)**. Probes queue, so a switch during auto-size doesn't time two colonies at once. A switch doesn't re-run auto-size.

**Cache.** The key becomes `tidepool-autosize-v2`, holding `{ perParticle, perCandidate }` per engine. The v1 entry is deleted. Anything unreadable or out of range counts as missing and is measured again. (An unusable cached timing used to mean the 50,000 / 4,000 fallback; that now applies only when probing fails.)

**Auto-size** uses the same model, including reach, so Fit to device with a long reach picks a smaller colony.

**Panel.** `ui.setCaps({ populationMax, reachMax, spaceMin })` sets the existing sliders' `max` and `min`. A slider's own value never changes its own limit, so the one being dragged keeps its range. Population still commits on release.

## Non-goals

- Speed: caps assume one step per frame, so Speed 4 can still cost four steps.
- Measuring drawing time, or adapting while running.
- Per-colony clumping estimates, or limits on groups or rules.
- Telling the user why a slider stops.

## Testing

- `tests/calibrate.js`: the model, solving the probe (including noisy and unusable timings), cache parsing, auto-size, and for 720 combinations of cost and settings that each cap is the last step that fits, that fitting never grows anything, and that current settings are never outside their own caps.
- `tests/caps.js`: typing and dragging past a limit, no reseed during drags, Randomize, history, a shared link, panel engine switch (also back and forth during the probe), device loss, old and invalid cache entries, and that the probe leaves reach and rules alone. Costs are planted, so results don't depend on the machine.
- `tests/autosize.js`, `autosize-guards.js` and `history.js` updated for the new key, the reprobe and the density-keeping restore.
- **Validation** (`bench-caps.js`, two runs, 16 shapes each at their caps): neutral step over prediction, CPU median 1.13 (1.04 to 1.27), WebGPU median 1.03 (0.83 to 1.37, including the contaminated row). Settled colonies within 15 ms: CPU 88%, WebGPU 96%; the worst took 28 ms and 18 ms. So the CPU model runs about 13% optimistic, inside the 0.8 factor.
- **Not verified:** any other device, Safari or Firefox, and how the moving limits feel by hand.
