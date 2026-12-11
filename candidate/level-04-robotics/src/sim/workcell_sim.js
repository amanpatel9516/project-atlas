/**
 * Deterministic Simulated Workcell (FANUC R-30iB Plus + PLC Track + Migatronic Sigma Anybus RCI4)
 *
 * Models physical state, sequential safety interlocks, Anybus 16-byte Input / 19-byte Output
 * assembly registers (10010208 v1.04), and deterministic fault injection.
 */

import { ERROR_CODES, ROBOT_SPEC, TRACK_SPEC } from '../hal/interfaces.js';

export class WorkcellSimulator {
  constructor() {
    this.reset();
  }

  reset() {
    this.simTimeMs = 0;
    this.estopActive = false;

    // PLC Track state
    this.track = {
      initialized: false,
      positionMm: 0,
      targetMm: 0,
      inPosition: true,
      moving: false,
      fault: null,
    };

    // FANUC Robot state
    this.robot = {
      initialized: false,
      servoOn: false,
      jointsDeg: [...ROBOT_SPEC.homeJointsDeg],
      poseMmDeg: [...ROBOT_SPEC.homePoseMmDeg],
      retracted: true,
      fault: null,
    };

    // Migatronic Anybus RCI4 Buffers (16-byte Input to RCI4, 19-byte Output from RCI4)
    this.welderInput = new Uint8Array(16);
    this.welderOutput = new Uint8Array(19);
    this.welder = {
      initialized: false,
      machineReady: true,
      arcDetect: false,
      processActive: false,
      wireStick: false,
      gasFault: false,
      waterCoolerOn: true,
      weldSimulation: false,
      errorModule: 0,
      errorCode: 0,
      targetCurrentA: 180,
      targetVoltageTrimV: 0,
      programNo: 112,
      processType: 'Pulse',
      wireFeeder: 1,
      actualCurrentA: 0,
      actualVoltageV: 0,
      actualGasFlowLpm: 0,
      actualWireSpeedMpm: 0,
    };

    // Fault injection triggers (for testing real-world failure modes)
    this.faults = {
      arcLossAtStep: null,
      gasFaultActive: false,
      wireStickAfterWeld: false,
      trackTimeout: false,
      estopAtStep: null,
      moveStepCounter: 0,
    };

    this._syncWelderOutputBuffer();
  }

  injectFaults(config = {}) {
    this.faults = {
      ...this.faults,
      ...config,
    };
    if (config.gasFaultActive) {
      this.welder.gasFault = true;
      this.welder.machineReady = false;
      this.welder.errorModule = 1;
      this.welder.errorCode = 4; // E01-04: Gas pressure too low (05-migatronic-anybus-mapping.pdf p.4)
      this._syncWelderOutputBuffer();
    }
  }

  isArmRetracted() {
    // Arm is considered safely retracted for track travel when Z >= 500 mm or at home pose
    return this.robot.poseMmDeg[2] >= 500;
  }

  checkTrackInterlock() {
    if (this.estopActive) return { ok: false, code: ERROR_CODES.ERR_ESTOP, reason: 'E-Stop active.' };
    if (this.welder.arcDetect || this.welder.processActive) {
      return { ok: false, code: ERROR_CODES.ERR_INTERLOCK, reason: 'Cannot move track while welding arc/process is active.' };
    }
    if (!this.isArmRetracted()) {
      return {
        ok: false,
        code: ERROR_CODES.ERR_INTERLOCK,
        reason: `Cannot move track while arm is not retracted (Z=${this.robot.poseMmDeg[2].toFixed(1)}mm < 500mm).`,
      };
    }
    return { ok: true };
  }

  /**
   * Process 16-byte INPUT buffer written to Migatronic Anybus RCI4.
   */
  writeWelderInputBuffer(buf16) {
    this.welderInput = Uint8Array.from(buf16);

    const b1 = buf16[0];
    const b2 = buf16[1];
    const b16 = buf16[15];

    const quickStop = Boolean(b1 & 0x01);
    const arcStart = Boolean(b1 & 0x04);
    const gasPurge = Boolean(b1 & 0x40);
    const weldSim = Boolean(b2 & 0x40);
    const resetErr = Boolean(b16 & 0x01);

    if (resetErr) {
      if (!this.faults.gasFaultActive) {
        this.welder.gasFault = false;
        this.welder.wireStick = false;
        this.welder.errorModule = 0;
        this.welder.errorCode = 0;
        this.welder.machineReady = true;
      }
    }

    // Decode Voltage Trim (bytes 4-5, [V*50 + 500])
    const rawTrim = (buf16[3] << 8) | buf16[4];
    this.welder.targetVoltageTrimV = Number(((rawTrim - 500) / 50).toFixed(2));

    // Decode Welding Current (bytes 6-7, [A*10])
    const rawCurr = (buf16[5] << 8) | buf16[6];
    this.welder.targetCurrentA = Number((rawCurr / 10).toFixed(1));

    // Decode Program (bytes 11-12)
    const prog = (buf16[10] << 8) | buf16[11];
    if (prog >= 5 && prog <= 999) {
      this.welder.programNo = prog;
    } else if (prog !== 0) {
      this.welder.errorModule = 7;
      this.welder.errorCode = 14; // E07-14
      this.welder.machineReady = false;
    }

    // Decode Process (byte 13)
    const procByte = buf16[12];
    const procMap = { 0x01: 'DC', 0x02: 'Pulse', 0x04: 'PowerArc', 0x08: 'IAC', 0x10: 'PowerArc Pulse' };
    if (procMap[procByte]) this.welder.processType = procMap[procByte];

    this.welder.weldSimulation = weldSim;

    if (quickStop) {
      if (this.welder.arcDetect || this.welder.processActive) {
        this.welder.errorModule = 7;
        this.welder.errorCode = 12; // E07-12 Quick-Stop during welding
        this.welder.machineReady = false;
      }
      this.welder.arcDetect = false;
      this.welder.processActive = false;
      this.welder.actualCurrentA = 0;
      this.welder.actualVoltageV = 0;
      this.welder.actualGasFlowLpm = 0;
      this.welder.actualWireSpeedMpm = 0;
    } else if (arcStart) {
      if (this.welder.gasFault || !this.welder.machineReady) {
        this.welder.arcDetect = false;
        this.welder.processActive = false;
      } else {
        this.welder.processActive = true;
        this.welder.arcDetect = true;
        this.welder.actualCurrentA = weldSim ? 0 : this.welder.targetCurrentA;
        this.welder.actualVoltageV = weldSim ? 0 : Number((21.5 + this.welder.targetVoltageTrimV).toFixed(1));
        this.welder.actualGasFlowLpm = 14.5;
        this.welder.actualWireSpeedMpm = weldSim ? 0 : 7.4;
      }
    } else {
      const wasWelding = this.welder.arcDetect;
      this.welder.arcDetect = false;
      this.welder.processActive = gasPurge;
      this.welder.actualCurrentA = 0;
      this.welder.actualVoltageV = 0;
      this.welder.actualGasFlowLpm = gasPurge ? 14.0 : 0;
      this.welder.actualWireSpeedMpm = 0;
      if (wasWelding && this.faults.wireStickAfterWeld) {
        this.welder.wireStick = true;
      }
    }

    this._syncWelderOutputBuffer();
    return Uint8Array.from(this.welderOutput);
  }

  readWelderOutputBuffer() {
    this._syncWelderOutputBuffer();
    return Uint8Array.from(this.welderOutput);
  }

  _syncWelderOutputBuffer() {
    const out = this.welderOutput;
    out.fill(0);

    let b1 = 0;
    if (this.welder.arcDetect) b1 |= 0x01;       // Bit #1 Arc Detect
    if (this.welder.processActive) b1 |= 0x02;   // Bit #2 Process Active
    if (this.welder.wireStick) b1 |= 0x08;       // Bit #4 Wire Stick
    if (this.welder.gasFault) b1 |= 0x40;        // Bit #7 Gas Fault
    if (this.welder.waterCoolerOn) b1 |= 0x80;   // Bit #8 Water Cooler
    out[0] = b1;

    const volt10 = Math.round(this.welder.actualVoltageV * 10);
    out[2] = (volt10 >> 8) & 0xff;
    out[3] = volt10 & 0xff;

    const curr10 = Math.round(this.welder.actualCurrentA * 10);
    out[4] = (curr10 >> 8) & 0xff;
    out[5] = curr10 & 0xff;

    const gas10 = Math.round(this.welder.actualGasFlowLpm * 10);
    out[6] = (gas10 >> 8) & 0xff;
    out[7] = gas10 & 0xff;

    const wire10 = Math.round(this.welder.actualWireSpeedMpm * 10);
    out[8] = (wire10 >> 8) & 0xff;
    out[9] = wire10 & 0xff;

    // Error Code (bytes 11-12)
    out[10] = this.welder.errorModule & 0xff;
    out[11] = this.welder.errorCode & 0xff;

    // Program (bytes 14-15)
    out[13] = (this.welder.programNo >> 8) & 0xff;
    out[14] = this.welder.programNo & 0xff;

    // Byte 19 Bit #145 Machine Ready
    out[18] = this.welder.machineReady ? 0x01 : 0x00;
  }

  stepMotion(dtMs) {
    this.simTimeMs += dtMs;
    this.faults.moveStepCounter += 1;

    if (this.faults.estopAtStep !== null && this.faults.moveStepCounter >= this.faults.estopAtStep) {
      this.estopActive = true;
      this.welder.arcDetect = false;
      this.welder.processActive = false;
      this.welder.machineReady = false;
      this._syncWelderOutputBuffer();
    }

    if (this.faults.arcLossAtStep !== null && this.welder.arcDetect && this.faults.moveStepCounter >= this.faults.arcLossAtStep) {
      this.welder.arcDetect = false;
      this.welder.processActive = false;
      this.welder.actualCurrentA = 0;
      this.welder.actualVoltageV = 0;
      this.welder.errorModule = 3;
      this.welder.errorCode = 11; // Simulated arc-loss fault E03-11
      this.welder.machineReady = false;
      this._syncWelderOutputBuffer();
    }
  }
}
