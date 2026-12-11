# Level 2 — Efficiency Optimization Notes

## 1. Baseline Captured (`candidate/experiments/baseline_metrics.json`)
Captured across all 6 scenarios (`2` seeded runs each, `startSeed=100`):
- **Aggregate:** `pass=12/12 | avgTime=6.3399s | avgJoint=10.4917rad | avgPath=2.0148m | avgCmds=9.17`
- **`efficiency_corridor`:** `time=6.708s | joint=12.8884rad | path=1.9618m | cmds=9`

## 2. Hypotheses & Changes Made
1. **Verified `speedScale = 1.0` (from Black Box audit of `packages/robot-model/index.js`):**
   - `REC-02` / `05_shift_beta_contradiction.md` falsely claimed `0.80` was the safe max. `timing.maxSpeedScale` is `1.0`. Increasing collision-checked moves to `speedScale = 1.0` directly cuts motion time.
2. **Mid-Height Corridor Waypoint Detection (`candidate/strategies/motionPlanner.js`):**
   - Added explicit vertical-gap detection between stacked obstacles (`lower_baffle` top `0.28 m` vs. `overhead_duct` bottom `0.62 m`), routing cleanly through the `~0.44 m` corridor instead of taking wide detours.
3. **Command-Overhead & Hover Reduction (`candidate/controller/missionController.js`):**
   - Reduced `hoverOffset` from `0.14 m` to `0.09 m`, skipped `prePickHover`/`prePlaceHover` when a 1-segment `checkCollision` check is already clear, and removed the redundant post-release retract (`0.15 s` overhead + motion saved).

## 3. Before vs. After Benchmark (`--compare-baseline`)
- **Aggregate:** `pass=12/12 | avgTime=5.0473s (+20.39%) | avgJoint=9.08rad (+13.46%) | avgPath=1.7892m (+11.2%) | avgCmds=8.33 (+9.16%) | collisions=0`
- **`efficiency_corridor`:** `time=5.2869s (-21.2%) | joint=8.5948rad (-33.3%) | path=1.6632m (-15.2%)`

## 4. Trade-Off Accepted
- Tightened planner primary `safetyMargin` from `8 mm` to `5 mm` and hover clearance from `140 mm` to `90 mm`, plus `speedScale = 1.0`. All moves remain 100% swept-collision-checked (`0` collisions, `0` constraint violations across all 6 scenarios).
