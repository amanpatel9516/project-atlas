/**
 * Migatronic Sigma Anybus EtherNet/IP Adapter
 *
 * Exact 16-byte INPUT (to RCI4) and 19-byte OUTPUT (from RCI4) register mapping
 * per `05-migatronic-anybus-mapping.pdf` (AnyBus Configuration - 10010208 v1.04).
 */

import { ERROR_CODES, fail, ok } from '../hal/interfaces.js';

const PROCESS_BITS = Object.freeze({
  DC: 0x01,           // Bit #97
  Pulse: 0x02,        // Bit #98
  PowerArc: 0x04,     // Bit #99
  IAC: 0x08,          // Bit #100
  'PowerArc Pulse': 0x10, // Bit #101
});

export class MigatronicAnybusAdapter {
  constructor(sim, logger) {
    this.id = 'migatronic-anybus-rci4';
    this.protocol = 'EtherNet/IP Implicit Assembly (16B Out / 19B In, 10010208 v1.04)';
    this.sim = sim;
    this.log = logger;
    this.txBuf = new Uint8Array(16);
  }

  _hex(buf) {
    return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join(' ');
  }

  _decodeOutput(out) {
    const b1 = out[0];
    const b19 = out[18];
    const errMod = out[10];
    const errCode = out[11];
    return {
      arcDetect: Boolean(b1 & 0x01),       // Bit #1
      processActive: Boolean(b1 & 0x02),   // Bit #2
      touchSense: Boolean(b1 & 0x04),      // Bit #3
      wireStick: Boolean(b1 & 0x08),       // Bit #4
      gasFault: Boolean(b1 & 0x40),        // Bit #7
      waterCooler: Boolean(b1 & 0x80),     // Bit #8
      actualVoltageV: ((out[2] << 8) | out[3]) / 10,
      actualCurrentA: ((out[4] << 8) | out[5]) / 10,
      actualGasFlowLpm: ((out[6] << 8) | out[7]) / 10,
      actualWireSpeedMpm: ((out[8] << 8) | out[9]) / 10,
      errorString: `E${String(errMod).padStart(2, '0')}-${String(errCode).padStart(2, '0')}`,
      hasError: errMod !== 0 || errCode !== 0,
      machineReady: Boolean(b19 & 0x01),   // Bit #145
    };
  }

  async init() {
    this.sim.welder.initialized = true;
    this.txBuf.fill(0);
    // Lock Panel (Byte 1 Bit #2) + Wire Feeder #1 (Byte 15 Bit #113)
    this.txBuf[0] = 0x02;
    this.txBuf[14] = 0x01;
    const out = this.sim.writeWelderInputBuffer(this.txBuf);
    const status = this._decodeOutput(out);
    this.log('MIGATRONIC', 'EIP-TX', `LockPanel=1, Feeder=#1 | bytes=[${this._hex(this.txBuf)}]`);
    this.log('MIGATRONIC', 'EIP-RX', `MachineReady=${status.machineReady}, Error=${status.errorString}, WaterCooler=${status.waterCooler}`);
    if (!status.machineReady || status.gasFault) {
      return fail(status.gasFault ? ERROR_CODES.ERR_GAS_FAULT : ERROR_CODES.ERR_WELDER_NOT_READY, `Welder not ready (${status.errorString})`, status);
    }
    return ok(status);
  }

  async configureRecipe({ currentA = 180, voltageTrimV = 0, programNo = 112, processType = 'Pulse', simulation = false } = {}) {
    if (!this.sim.welder.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'Welder not initialized.');
    if (currentA < 10 || currentA > 500 || voltageTrimV < -9.9 || voltageTrimV > 9.9 || !PROCESS_BITS[processType]) {
      return fail(ERROR_CODES.ERR_INVALID_RECIPE, 'Weld recipe parameter out of range.');
    }

    // Bytes 4-5: Voltage Trim [V*50 + 500]
    const trimEnc = Math.round(voltageTrimV * 50 + 500);
    this.txBuf[3] = (trimEnc >> 8) & 0xff;
    this.txBuf[4] = trimEnc & 0xff;

    // Bytes 6-7: Welding Current [A*10]
    const currEnc = Math.round(currentA * 10);
    this.txBuf[5] = (currEnc >> 8) & 0xff;
    this.txBuf[6] = currEnc & 0xff;

    // Byte 10: Job = 0 (Normal mode)
    this.txBuf[9] = 0;

    // Bytes 11-12: Program Pxxx
    this.txBuf[10] = (programNo >> 8) & 0xff;
    this.txBuf[11] = programNo & 0xff;

    // Byte 13: Welding Process
    this.txBuf[12] = PROCESS_BITS[processType];

    // Byte 2 Bit #15 (0x40): Weld Simulation
    if (simulation) this.txBuf[1] |= 0x40;
    else this.txBuf[1] &= ~0x40;

    const out = this.sim.writeWelderInputBuffer(this.txBuf);
    const status = this._decodeOutput(out);
    this.log('MIGATRONIC', 'RECIPE', `P${programNo} ${processType} ${currentA}A trim=${voltageTrimV}V sim=${simulation} -> ${status.errorString}`);
    if (status.hasError) {
      return fail(ERROR_CODES.ERR_INVALID_RECIPE, `Welder rejected recipe (${status.errorString})`, status);
    }
    return ok(status);
  }

  async arcStart() {
    this.txBuf[0] &= ~0x01; // Clear Quick-Stop
    this.txBuf[0] |= 0x04;  // Bit #3 Arc Start = ON
    const out = this.sim.writeWelderInputBuffer(this.txBuf);
    const status = this._decodeOutput(out);
    this.log('MIGATRONIC', 'ARC-START', `ArcDetect=${status.arcDetect}, ProcessActive=${status.processActive}, I=${status.actualCurrentA}A, V=${status.actualVoltageV}V`);
    if (status.gasFault) return fail(ERROR_CODES.ERR_GAS_FAULT, `Gas fault (${status.errorString})`, status);
    if (!status.arcDetect) return fail(ERROR_CODES.ERR_ARC_IGNITION_FAIL, `Arc failed to ignite (${status.errorString})`, status);
    return ok(status);
  }

  async pollFeedback() {
    const out = this.sim.readWelderOutputBuffer();
    return this._decodeOutput(out);
  }

  async arcEnd() {
    this.txBuf[0] &= ~0x04; // Bit #3 Arc Start = OFF
    const out = this.sim.writeWelderInputBuffer(this.txBuf);
    const status = this._decodeOutput(out);
    this.log('MIGATRONIC', 'ARC-END', `ArcDetect=${status.arcDetect}, WireStick=${status.wireStick}`);
    if (status.wireStick) {
      return fail(ERROR_CODES.ERR_WIRE_STICK, 'Wire stick detected after arc end (Output Byte 1 Bit #4).', status);
    }
    return ok(status);
  }

  async quickStop() {
    this.txBuf[0] |= 0x01;  // Bit #1 Quick-Stop = ON
    this.txBuf[0] &= ~0x04; // Clear Arc Start
    const out = this.sim.writeWelderInputBuffer(this.txBuf);
    const status = this._decodeOutput(out);
    this.log('MIGATRONIC', 'QUICK-STOP', `QuickStop asserted -> ${status.errorString}`);
    return ok(status);
  }
}
