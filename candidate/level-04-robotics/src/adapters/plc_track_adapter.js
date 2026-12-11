/**
 * PLC Motorized Linear Track Adapter (Modbus TCP / EtherNet/IP)
 *
 * The PLC retains closed-loop servo/drive control of the linear track.
 * The Raspberry Pi CLI sends target position commands and verifies InPosition + SafetyInterlock.
 */

import { ERROR_CODES, TRACK_SPEC, fail, ok } from '../hal/interfaces.js';

export class PlcTrackAdapter {
  constructor(sim, logger) {
    this.id = 'plc-linear-track';
    this.protocol = 'Modbus TCP / EtherNet/IP (PLC Retains Closed-Loop Drive)';
    this.sim = sim;
    this.log = logger;
  }

  async init() {
    this.sim.track.initialized = true;
    this.sim.track.fault = null;
    this.log('PLC-TRACK', 'TX', 'HR[100:CMD_ENABLE]=1, HR[101:HOME_REQ]=1');
    this.log('PLC-TRACK', 'RX', `IR[200:READY]=1, IR[201:POS_MM]=${this.sim.track.positionMm.toFixed(1)}, IR[202:IN_POS]=1`);
    return ok({ positionMm: this.sim.track.positionMm, inPosition: true });
  }

  async moveTo(targetMm) {
    if (!this.sim.track.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'PLC Track not initialized.');
    if (targetMm < TRACK_SPEC.minMm || targetMm > TRACK_SPEC.maxMm) {
      return fail(ERROR_CODES.ERR_TRACK_LIMIT, `Target ${targetMm} mm outside [${TRACK_SPEC.minMm}, ${TRACK_SPEC.maxMm}] mm.`);
    }

    const interlock = this.sim.checkTrackInterlock();
    if (!interlock.ok) {
      this.log('PLC-TRACK', 'INTERLOCK', `BLOCKED: ${interlock.reason}`);
      return fail(interlock.code, interlock.reason);
    }

    this.log('PLC-TRACK', 'TX', `HR[102:TARGET_MM]=${targetMm.toFixed(1)}, HR[103:MOVE_EXEC]=1`);
    if (this.sim.faults.trackTimeout) {
      this.sim.track.fault = 'TRACK_MOVE_TIMEOUT';
      this.log('PLC-TRACK', 'RX', 'IR[203:FAULT]=ERR_TRACK_TIMEOUT (Drive did not reach InPosition within window)');
      return fail(ERROR_CODES.ERR_TRACK_TIMEOUT, 'PLC track failed to confirm InPosition within timeout.');
    }

    const dist = Math.abs(targetMm - this.sim.track.positionMm);
    const travelMs = Math.round((dist / TRACK_SPEC.speedMmPerSec) * 1000);
    this.sim.stepMotion(travelMs);
    this.sim.track.targetMm = targetMm;
    this.sim.track.positionMm = targetMm;
    this.sim.track.inPosition = true;

    this.log('PLC-TRACK', 'RX', `IR[201:POS_MM]=${targetMm.toFixed(1)}, IR[202:IN_POS]=1 (${travelMs} ms)`);
    return ok({ positionMm: targetMm, inPosition: true, travelMs });
  }
}
