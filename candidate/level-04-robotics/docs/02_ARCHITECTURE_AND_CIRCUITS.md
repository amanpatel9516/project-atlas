# Task 2 — Electrical & Communication Architecture (Plus Hand-Drawing Guide)

## 1. Recommended Architecture (Hub-and-Spoke over Industrial Ethernet + Hardwired Safety)

```mermaid
flowchart LR
  RPi["Raspberry Pi 4/5 (CLI Orchestrator)"]
  SW["Managed Industrial Ethernet Switch (24V DC)"]
  FANUC["FANUC R-30iB Plus Controller (Motion Owner)"]
  PLC["Track PLC + Servo Drive (Track Owner)"]
  MIG["Migatronic Sigma + Anybus RCI4 (Weld Owner)"]
  SAF["Dual-Channel Safety Relay (Hardwired 24V DC E-Stop Loop)"]

  RPi -- "EtherNet/IP or TCP/IP Socket" --> SW
  SW -- "EtherNet/IP (UOP + PR/R) or KAREL TCP" --> FANUC
  SW -- "Modbus TCP / EtherNet/IP" --> PLC
  SW -- "EtherNet/IP Implicit I/O (16B Out / 19B In)" --> MIG
  SAF -. "Hardwired 24V Dual-Ch (EES1/2, STO, Quick-Stop)" .-> FANUC
  SAF -. "Hardwired 24V STO" .-> PLC
  SAF -. "Hardwired 24V Quick-Stop" .-> MIG
```

### Control Ownership & Signal Directions
1. **Raspberry Pi (Supervisor / CLI):** Owns mission sequencing, recipe selection, and cross-device interlocks. Never runs real-time servo loops.
2. **FANUC R-30iB Plus (Robot Motion Owner):** Owns 6-axis kinematics, trajectory interpolation, and servo drives. Receives `PR[1]`/`R[1..2]`/`UOP` (or KAREL TCP) and returns `DI[101:IN_POS]` / `UO[1..4]`.
3. **PLC (Linear Track Owner):** Owns track servo drive, homing, and hardware limit switches. Receives `TargetPos_mm` + `MoveExecute` and returns `ActualPos_mm` + `InPosition` + `TrackFault`.
4. **Migatronic Sigma Anybus (Process Owner):** Owns power electronics, synergic waveform, wire feed, and gas valve. Receives 16-byte Input assembly and streams 19-byte Output assembly (`ArcDetect`, `GasFault`, `WireStick`, `MachineReady`).
5. **Hardwired Safety Relay (24V DC):** Dual-channel E-Stop mushroom buttons + cell door interlocks wired directly to FANUC `EES1/EES2`, PLC Drive STO, and Migatronic Quick-Stop—independent of Ethernet or Raspberry Pi software!

### Electrical Compatibility
- **Control Power:** 24V DC regulated industrial PSU for Raspberry Pi (via 24V→5V buck converter), Ethernet switch, PLC, and safety relay.
- **Welder Isolation:** High-current weld ground clamped directly to workpiece; EOAT torch neck electrically isolated from FANUC wrist flange (`04-fanuc-mechanical-unit.pdf`) to prevent HF/weld return currents from damaging controller electronics.
- **EMI Protection:** Shielded Cat6A Ethernet cables routed separately from high-current weld leads and 400V 3-phase power.

---

## 2. Alternative Architecture & Trade-Offs
- **Alternative:** **PLC as EtherNet/IP Scanner** (Raspberry Pi → PLC → FANUC & Migatronic).
  - *Pros:* Deterministic real-time cyclic scan (`4–10 ms`) owned by industrial PLC; RPi only sends high-level job triggers.
  - *Cons:* Harder to hot-swap FANUC KAREL Socket vs. TP/UOP from Python/Node CLI; requires PLC ladder/ST edits for every new robot/welder register.
- **Why Our Chosen Architecture Wins Here:** Keeping Raspberry Pi as the unified HAL supervisor over a managed switch lets us support both `EtherNet/IP` and `KAREL TCP/IP` cleanly in software while keeping hardwired 24V safety independent.

---

## 3. Quick Hand-Drawing Guide (For Paper Submission)
Draw 4 boxes on paper connected to a central **Ethernet Switch** box, plus a **24V Safety Relay** bar at the bottom:
1. Top-left: **Raspberry Pi (CLI)** → solid bidirectional Ethernet arrow to Switch.
2. Top-right: **FANUC R-30iB Plus** → solid arrow (`EtherNet/IP UOP+PR` OR `KAREL TCP 59002`).
3. Middle-right: **PLC + Linear Track Motor** → solid arrow (`Modbus TCP / EtherNet/IP`) → motor + encoder + limit switches.
4. Bottom-right: **Migatronic Sigma + Anybus RCI4** → solid arrow (`EtherNet/IP 16B/19B`) → torch + wire feeder + gas valve + ground clamp.
5. Bottom bar (dashed/red): **24V Dual-Channel E-Stop Safety Relay** wired directly to FANUC (`EES1/2`), PLC (`STO`), and Migatronic (`Quick-Stop`).
