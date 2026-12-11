# Task 1 — Documentation & Capability Inventory

## 1. FANUC Robot + R-30iB Plus Controller
**Sources:** `01-fanuc-programming.pdf`, `02-fanuc-initial-setup.pdf`, `03-fanuc-basic-operator.pdf`, `04-fanuc-mechanical-unit.pdf`

| Capability | Mechanism / Signal | Reference | Use in Our System |
|---|---|---|---|
| **Motion Primitives** | TP instructions `J` (Joint), `L` (Linear), `C` (Circular) | `01-fanuc-programming.pdf` | Mapped to `movej()` and `movel()` |
| **Dynamic Pose & Speed Registers** | Position Registers `PR[i]` (`WORLD`/`USER`/`JOINT`), Numeric Registers `R[i]` | `01-fanuc-programming.pdf` | `PR[1]` carries target pose; `R[1]=1\|2` selects J/L; `R[2]` sets speed |
| **Remote Program Control (UOP)** | `UI[1:IMSTP]`, `UI[2:HOLD]`, `UI[3:SFSPD]`, `UI[5:FAULT_RESET]`, `UI[6:START]`, `UO[1:CMDENBL]`, `UO[3:PRG_RUN]`, `UO[4:PAUSED]` | `02-fanuc-initial-setup.pdf` | Remote start/stop/hold/fault-reset from Raspberry Pi / PLC over EtherNet/IP |
| **Control Method #1 (TP + EtherNet/IP)** | R-30iB Plus EtherNet/IP Adapter + `ATLAS_MAIN.TP` polling `DI/DO` + `PR[1]`/`R[1..2]` | `01-fanuc-programming.pdf`, `02-fanuc-initial-setup.pdf` | Implemented in `src/adapters/fanuc_tp_adapter.js` |
| **Control Method #2 (KAREL Socket)** | KAREL User Socket Messaging (`MSG_CONNECT`, TCP/IP Server) | `01-fanuc-programming.pdf`, `02-fanuc-initial-setup.pdf` | Implemented in `src/adapters/fanuc_karel_adapter.js` |
| **Safety & Mode** | Dual-channel E-Stop (`EES1/2`), Fence (`EAS1/2`), `T1/T2/AUTO` modes | `03-fanuc-basic-operator.pdf` | Hardware E-Stop loop must remain hardwired; `AUTO` required for remote UOP |
| **Mechanical Envelope** | ARC Mate 100iD: 6 axes, 1441 mm reach, 12 kg payload, dress-pack routing | `04-fanuc-mechanical-unit.pdf` | Enforced in adapter reach & joint-limit pre-checks |

---

## 2. Migatronic Sigma Welder + Anybus EtherNet/IP (RCI4)
**Source:** `05-migatronic-anybus-mapping.pdf` (`AnyBus Configuration - 10010208 v1.04`)

### 16-Byte INPUT Assembly (Controller → Welder)
- **Byte 1 (`Bits 1–8`):** `Bit #1 Quick-Stop` (triggers `E07-12` if asserted while welding), `Bit #2 Lock Panel`, `Bit #3 Arc Start`, `Bit #4 Torch Cleaning`, `Bit #7 Shield Gas Purge`.
- **Byte 2 (`Bits 9–16`):** `Bit #11 Touch Sense Enable` (60s auto-timeout), `Bit #15 Weld Simulation` (`Arc Detect` + `Process Active` ON without real arc), `Bit #16 Tack Welding`.
- **Byte 3 (`Bits 17–24`):** `Bit #18 Wire Inch Forward`, `Bit #19 Wire Inch Retract`.
- **Bytes 4–5:** `Set Welding Voltage Trim` (`V * 50 + 500`, `0–1000` = `-9.9 to +9.9 V`).
- **Bytes 6–7:** `Set Welding Current` (`A * 10`, `E07-17` if out of range).
- **Byte 10:** `Job Number Index` (`0` = Normal mode, `1–255` = Job mode, `E29-05` if invalid).
- **Bytes 11–12:** `Welding Program` (`5–999` = `Pxxx`, `E07-14` if invalid).
- **Byte 13:** `Welding Process` (`Bit 97 DC`, `98 Pulse`, `99 PowerArc`, `100 IAC`, `101 PowerArc Pulse`, `E07-41` if invalid).
- **Byte 15:** `Wire Feeder` (`#1–#4`, `E07-03` if invalid).
- **Byte 16:** `Bit #121 Reset Error`.

### 19-Byte OUTPUT Assembly (Welder → Controller)
- **Byte 1 (`Bits 1–8`):** `Bit #1 Arc Detect`, `Bit #2 Process Active`, `Bit #3 Touch Sense`, `Bit #4 Wire Stick`, `Bit #7 Gas Fault`, `Bit #8 Water Cooler`.
- **Bytes 3–4:** `Actual Welding Voltage` (`V * 10`).
- **Bytes 5–6:** `Actual Welding Current` (`A * 10`).
- **Bytes 7–8:** `Actual Gas Flow` (`L/min * 10`).
- **Bytes 9–10:** `Actual Wire Speed` (`m/min * 10`).
- **Bytes 11–12:** `Error Code` (Low byte = Module, High byte = Code, e.g., `E01-04` = Gas pressure too low).
- **Byte 19:** `Bit #145 Machine Ready`.

---

## 3. PLC Motorized Linear Track
- PLC retains closed-loop servo/stepper drive ownership (limit switches, encoder feedback, brake).
- Raspberry Pi sends high-level `TargetPos_mm` + `MoveExecute` over Modbus TCP / EtherNet/IP and awaits `InPosition` + `TrackFault` status.
