# Level 2 Engineering Questionnaire — Answers

1. **Black Box Design**:
   I built a persistent JSON + Markdown knowledge base under `candidate/black-box/` (`handover.json` + `handover.md`) backed by `candidate/black-box/store.js` (`saveEntry`, `listEntries`, `queryEntries`, `exportHandover`). Separating `verifiedFacts`, `outdatedOrFalseClaims`, `keyFiles`, and `nextActions` with exact citations lets any new teammate or AI session query specific topics (e.g., `speedScale`) or load a 1-page briefing without re-reading raw shift logs.

2. **Contradictions Caught**:
   First, `REC-02` / `05_shift_beta_contradiction.md` claimed `0.80` was the safe maximum `speedScale`, which I disproved in `packages/robot-model/index.js` where `timing.maxSpeedScale = 1.0` (`1.2` only failed because it exceeded `1.0`). Second, `05_shift_beta_contradiction.md` blamed IK inaccuracy and proposed rewriting `packages/kinematics/index.js`, whereas `REC-06` (`06_raw_fault_trace.json`) proved `moveToPose` landed within `dXY = 9.4 mm` (`< 32 mm` `graspRadiusXY`) and the true root cause was a transient `GRIPPER_SLIP_FAULT`.

3. **Optimization Hypothesis & Result**:
   From `candidate/experiments/baseline_metrics.json` (`avgTime=6.3399s`, `avgJoint=10.4917rad`, `avgPath=2.0148m`, `avgCmds=9.17`), I targeted sub-maximal `speedScale`, wide `0.14 m` hover clearances, redundant move commands (`0.15 s` overhead each), and high-detour routing in `efficiency_corridor`. Using `speedScale = 1.0`, `0.09 m` hover clearance, 1-segment direct pick/place checks, and vertical-gap mid-corridor detection improved aggregate metrics to `avgTime=5.0473s (+20.39%)`, `avgJoint=9.08rad (+13.46%)`, `avgPath=1.7892m (+11.2%)`, and `avgCmds=8.33 (+9.16%)` with `12/12` passes and `0` collisions.

4. **Trade-Offs & Continuity**:
   I accepted a tighter primary planner `safetyMargin` (`5 mm` vs. `8 mm`), lower `90 mm` hover clearance, and `speedScale = 1.0` in exchange for `~20.4%` faster cycle time; every segment is still swept-collision-checked by `checkCollision`. A fresh AI session can immediately understand the exact workcell state, debunked rumors, and optimization constraints solely from `candidate/black-box/handover.md` and `store.js`.
