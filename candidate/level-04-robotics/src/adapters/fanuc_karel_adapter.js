/**
 * FANUC Robot Adapter — Method 2: KAREL User Socket Messaging (TCP/IP)
 *
 * Documented in:
 *   - 01-fanuc-programming.pdf (KAREL Socket Messaging / MSG_CONNECT / Motion Server)
 *   - 02-fanuc-initial-setup.pdf (Host Comm TCP/IP setup on R-30iB Plus)
 *
 * Implements the exact same HAL contract as FanucTpUopAdapter so application logic
 * can switch control methods without any rewrite.
 */

import { ERROR_CODES, FRAMES, ROBOT_SPEC, fail, ok } from '../hal/interfaces.js';

export class FanucKarelSocketAdapter {
  constructor(sim, logger) {
    this.id = 'fanuc-karel-socket';
    this.protocol = 'TCP/IP Socket Messaging (KAREL ATLAS_SRV.PC, Port 59002)';
    this.sim = sim;
    this.log = logger;
    this.seq = 0;
  }

  async init() {
    this.sim.robot.initialized = true;
    this.sim.robot.servoOn = true;
    this.sim.robot.fault = null;
    this.seq += 1;

    this.log('FANUC-KAREL', 'TCP-TX', JSON.stringify({ seq: this.seq, cmd: 'INIT_SERVOS', frame: 'WORLD' }));
    this.log('FANUC-KAREL', 'TCP-RX', JSON.stringify({ seq: this.seq, status: 'READY', model: ROBOT_SPEC.model }));
    return ok({
      adapter: this.id,
      protocol: this.protocol,
      program: 'ATLAS_SRV.PC',
      pose: [...this.sim.robot.poseMmDeg],
      jointsDeg: [...this.sim.robot.jointsDeg],
    });
  }

  async movej(jointsDeg, { speedPct = 50 } = {}) {
    if (!this.sim.robot.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'Robot not initialized.');
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop active.');
    for (let i = 0; i < 6; i++) {
      const [lo, hi] = ROBOT_SPEC.jointLimitsDeg[i];
      if (jointsDeg[i] < lo || jointsDeg[i] > hi) {
        return fail(ERROR_CODES.ERR_JOINT_LIMIT, `J${i + 1}=${jointsDeg[i]} deg outside [${lo}, ${hi}].`);
      }
    }

    this.seq += 1;
    this.log('FANUC-KAREL', 'TCP-TX', JSON.stringify({ seq: this.seq, cmd: 'MOVEJ', jointsDeg, speedPct }));
    this.sim.stepMotion(120);
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop triggered during KAREL MOVEJ.');

    this.sim.robot.jointsDeg = [...jointsDeg];
    const isHome = jointsDeg.every((v, i) => Math.abs(v - ROBOT_SPEC.homeJointsDeg[i]) < 1e-3);
    this.sim.robot.poseMmDeg = isHome
      ? [...ROBOT_SPEC.homePoseMmDeg]
      : [520 + jointsDeg[1] * 3, jointsDeg[0] * 5, Math.max(120, 620 - Math.abs(jointsDeg[1]) * 4), 180, 0, 0];
    this.sim.robot.retracted = this.sim.isArmRetracted();

    this.log('FANUC-KAREL', 'TCP-RX', JSON.stringify({ seq: this.seq, status: 'DONE', poseMmDeg: this.sim.robot.poseMmDeg }));
    return ok({ adapter: this.id, frame: FRAMES.JOINT, jointsDeg: [...this.sim.robot.jointsDeg], poseMmDeg: [...this.sim.robot.poseMmDeg] });
  }

  async movel(poseMmDeg, { speedMmPerSec = 100, frame = FRAMES.WORLD } = {}) {
    if (!this.sim.robot.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'Robot not initialized.');
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop active.');
    const [x, y, z] = poseMmDeg;
    const reach = Math.hypot(x, y, z - 450);
    if (reach > ROBOT_SPEC.maxReachMm || reach < ROBOT_SPEC.minReachMm || z < ROBOT_SPEC.zMinMm || z > ROBOT_SPEC.zMaxMm) {
      return fail(ERROR_CODES.ERR_UNREACHABLE, `Target pose [${x}, ${y}, ${z}] unreachable.`);
    }

    this.seq += 1;
    this.log('FANUC-KAREL', 'TCP-TX', JSON.stringify({ seq: this.seq, cmd: 'MOVEL', frame, poseMmDeg, speedMmPerSec }));
    this.sim.stepMotion(80);
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop triggered during KAREL MOVEL.');

    this.sim.robot.poseMmDeg = [...poseMmDeg];
    this.sim.robot.retracted = this.sim.isArmRetracted();

    this.log('FANUC-KAREL', 'TCP-RX', JSON.stringify({ seq: this.seq, status: 'DONE', tcp: this.sim.robot.poseMmDeg.slice(0, 3) }));
    return ok({ adapter: this.id, frame, poseMmDeg: [...this.sim.robot.poseMmDeg], retracted: this.sim.robot.retracted });
  }

  async retract() {
    return this.movej(ROBOT_SPEC.homeJointsDeg, { speedPct: 60 });
  }

  async hold() {
    this.seq += 1;
    this.log('FANUC-KAREL', 'TCP-TX', JSON.stringify({ seq: this.seq, cmd: 'HOLD' }));
    return ok({ held: true });
  }
}
