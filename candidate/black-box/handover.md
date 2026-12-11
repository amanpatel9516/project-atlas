# ATLAS-6R Cell 04 — Persistent Shift Handover (Black Box)

> **Purpose:** Single source of truth distilled from `assessment/level-02/shift-records/` and verified directly against `packages/` source code. A fresh engineer or AI session can read this file (or query `candidate/black-box/store.js`) without re-reading raw logs.

---

## 1. Verified Facts & Physical Limits
- **`speedScale` range (`packages/robot-model/index.js`):** `[0.05, 1.0]` (`default = 0.7`). Every move command adds **`0.15 s`** dispatch/settle overhead; `openGripper()` / `closeGripper()` take **`0.35 s`** each.
- **Kinematics & Carried Box (`packages/robot-model/index.js`, `packages/collision-engine/index.js`, `01_shift_alpha_log.md`):** `dTool = 0.14 m`. `EM-01` is `0.07 × 0.07 × 0.08 m`, and swept collision checks include all links, gripper (`r = 0.034 m`), and the carried module OBB (`±0.04 m` Z around TCP).
- **Grasp & Release (`packages/robot-model/index.js`, `packages/simulation-engine/index.js`):** Grasp succeeds within **`≤ 32 mm` XY** and **`≤ 28 mm` Z** pointing downward. Releasing **`> 45 mm`** above destination surface triggers `UNSAFE_DROP_HEIGHT`.
- **IK Continuity (`REC-03`, `packages/kinematics/index.js`):** `solveIK` sorts valid branches by distance to `seedJoints` — always pass current joints as `seedJoints` to avoid ~180° wrist flips.
- **Workcell Changes (`MC-412`, `REC-06`):** Central barrier upgraded to `0.42 m`; Station B shifted `+40 mm` in `+Y` (`soak_test_fault`); bounded XY sensor noise (`≤ 10–12 mm`) and transient first-attempt `GRIPPER_SLIP_FAULT` are active.

---

## 2. Outdated / False / Misdiagnosed Claims (Do NOT Repeat)
| Old Claim | Status | Verified Truth & Citation |
|---|---|---|
| "`baffle_main` is `0.28 m` tall; `z = 0.36 m` always clears it." (`01_shift_alpha_log.md`) | **OUTDATED** | `MC-412` raised the barrier to `0.42 m`, and `obstacle_pillar_shifted.json` has a `0.88 m` column. Read `env.obstacles` dynamically. |
| "Safe max `speedScale` is `0.80`; never exceed `0.80`." (`REC-02`, `05_shift_beta_contradiction.md`) | **FALSE** | `REC-02` failed at `1.2` only because `timing.maxSpeedScale = 1.0` in `packages/robot-model/index.js`. `speedScale = 1.0` is valid. |
| "Station A grasp failed due to IK inaccuracy; rewrite `packages/kinematics/index.js`." (`05_shift_beta_contradiction.md`) | **MISDIAGNOSED** | `REC-06` shows `moveToPose` reached `dXY = 9.4 mm` (`< 32 mm` limit). Root cause was `GRIPPER_SLIP_FAULT`; `openGripper()` + retry succeeded. |

---

## 3. Key Code Files & Next Actions
- **Edit:** `candidate/controller/missionController.js`, `candidate/strategies/motionPlanner.js`
- **Read-only reference:** `packages/robot-model/index.js`, `packages/kinematics/index.js`, `packages/simulation-engine/index.js`
- **Next Actions:**
  1. Use `speedScale` up to `1.0` on verified collision-free transit moves.
  2. Reduce `moveCommandCount` (`0.15 s` overhead each) and `totalJointMovement` by routing through the mid-height corridor (`efficiency_corridor`) and minimizing unnecessary hover detours.
  3. Keep `graspWithRecovery()` (`inspectGripper()` + `openGripper()` + retry) and zero-bias pose averaging active across all 6 scenarios.
