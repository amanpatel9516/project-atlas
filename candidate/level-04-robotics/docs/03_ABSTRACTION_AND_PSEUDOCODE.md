# Task 3 — Unified Control Abstraction & Pseudocode

## 1. Common Interface Specification
- **Units:** `mm` (position), `deg` (orientation/joints), `mm/s` (linear speed), `%` (joint speed), `A` (current), `V` (voltage trim), `L/min` (gas), `m/min` (wire).
- **Coordinate Frames:** `WORLD` (workcell origin), `TRACK` (1D linear axis `0..3000 mm`), `TOOL` (torch tip), `JOINT` (`[J1..J6]`).
- **Operations:**
  - `init()` → `{ ok, code, data: { robot, track, welder } }`
  - `move_track(targetMm | 'A' | 'B')` → enforces `!arcDetect && !processActive && armRetracted`
  - `movej(jointsDeg, { speedPct })` → validates `jointLimitsDeg`
  - `movel(poseMmDeg, { speedMmPerSec, frame })` → validates `maxReachMm = 1441 mm`
  - `weld(recipe, seamEndPose, { speedMmPerSec, segments })` → configures Anybus recipe, ignites arc, interpolates `movel()` while polling `ArcDetect` & `GasFault`
  - `retract()` → moves to safe `HOME_JOINTS` (`Z >= 500 mm`)

## 2. Two Documented Robot Control Methods Behind One Interface
1. **`FanucTpUopAdapter` (`src/adapters/fanuc_tp_adapter.js`):** Uses `UI/UO` (UOP `START`, `HOLD`, `FAULT_RESET`), `PR[1]` (pose), `R[1..2]` (motion type/speed), and `DI/DO` handshake over EtherNet/IP.
2. **`FanucKarelSocketAdapter` (`src/adapters/fanuc_karel_adapter.js`):** Uses KAREL User Socket Messaging (`TCP/IP` JSON commands with sequence IDs on port `59002`).
Both implement `init()`, `movej()`, `movel()`, `retract()`, `hold()`—so `WeldCellController` swaps adapters with **zero** application-logic changes.

## 3. Pseudocode: Command-to-Device-to-Feedback & Complete Weld Cycle
```text
FUNCTION runCompleteCycle(recipe):
  ASSERT init() -> robot.init(), track.init(), welder.init()
  ASSERT move_track("A")           // PLC checks !arcActive AND arm.Z >= 500mm

  approach = seamStart + [0, 0, +120mm, 0, 0, 0]
  ASSERT movel(approach, speed=250mm/s)
  ASSERT movel(seamStart, speed=80mm/s)

  // Coordinated Weld
  ASSERT welder.configureRecipe(recipe)   // Packs 16-byte Anybus Input buffer
  ASSERT welder.arcStart()                // Sets Bit #3; verifies Output Bit #1 ArcDetect
  FOR seg = 1 TO N:
    wp = interpolate(seamStart, seamEnd, seg / N)
    IF NOT robot.movel(wp, speed=12mm/s):
      welder.quickStop(); ABORT
    fb = welder.pollFeedback()            // Reads 19-byte Anybus Output buffer
    IF NOT fb.arcDetect OR fb.gasFault:
      robot.hold(); welder.quickStop(); ABORT(ERR_ARC_LOST)
  ASSERT welder.arcEnd()                  // Clears Bit #3; checks Bit #4 WireStick == 0

  ASSERT retract()                        // Safe HOME pose (Z >= 500mm)
  ASSERT move_track("B")                  // Sequential interlock now satisfied
```
