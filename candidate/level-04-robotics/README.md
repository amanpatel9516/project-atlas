# Level 4 — Integrated Robotic Welding System (`candidate/level-04-robotics/`)

Complete unified CLI, dual FANUC adapters (`TP/UOP` & `KAREL Socket`), byte-accurate Migatronic Anybus RCI4 adapter (`10010208 v1.04`), PLC track adapter, simulated workcell, automated tests, and documentation for Tasks 1–5.

## Quick Run Commands
```bash
# 1. Run all 10 automated unit & fault-injection tests
node --test candidate/level-04-robotics/test/level4.test.js

# 2. Run complete nominal cycle (FANUC TP/UOP over EtherNet/IP)
node candidate/level-04-robotics/src/cli.js run-cycle --adapter tp-uop --save-trace

# 3. Run complete nominal cycle (FANUC KAREL Socket Messaging — zero app change)
node candidate/level-04-robotics/src/cli.js run-cycle --adapter karel-socket

# 4. Run real-world fault scenarios
node candidate/level-04-robotics/src/cli.js run-cycle --adapter karel-socket --fault arc-loss --save-trace
node candidate/level-04-robotics/src/cli.js run-cycle --fault gas-fault
node candidate/level-04-robotics/src/cli.js run-cycle --fault interlock
node candidate/level-04-robotics/src/cli.js run-cycle --fault track-timeout
node candidate/level-04-robotics/src/cli.js run-cycle --sim-weld

# 5. Interactive Raspberry Pi CLI mode
node candidate/level-04-robotics/src/cli.js interactive
```

## Documentation (Tasks 1–5)
- [`docs/01_CAPABILITY_INVENTORY.md`](./docs/01_CAPABILITY_INVENTORY.md) — PDF-cited capabilities
- [`docs/02_ARCHITECTURE_AND_CIRCUITS.md`](./docs/02_ARCHITECTURE_AND_CIRCUITS.md) — Architecture, safety, trade-offs & hand-drawing guide
- [`docs/03_ABSTRACTION_AND_PSEUDOCODE.md`](./docs/03_ABSTRACTION_AND_PSEUDOCODE.md) — Unified HAL & pseudocode
- [`docs/04_ENGINEERING_CONCLUSION.md`](./docs/04_ENGINEERING_CONCLUSION.md) — Conclusion & hardware deployment checklist
