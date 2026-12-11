/**
 * FANUC Robot Adapter — Method 1: TP Program + UOP / Register / GI-GO Handshake (EtherNet/IP)
 *
 * Documented in:
 *   - 01-fanuc-programming.pdf (PR[i], R[i], J/L motion instructions, DI/DO)
 *   - 02-fanuc-initial-setup.pdf (EtherNet/IP Adapter, UOP UI/UO, PNS/RSR, FAULT_RESET, START)
 */

import { ERROR_CODES, FRAMES, ROBOT_SPEC, fail, ok } from '../hal/interfaces.js';

export class FanucTpUopAdapter {
  constructor(sim, logger) {
    this.id = 'fanuc-tp-uop-eip';
    this.protocol = 'EtherNet/IP (UOP + PR[1] + R[1..3] + DI/DO)';
    this.sim = sim;
    this.log = logger;
  }

  async init() {
    this.sim.robot.initialized = true;
    this.sim.robot.servoOn = true;
    this.sim.robot.fault = null;

    this.log('FANUC-TP', 'UOP', 'UI[1:IMSTP]=1, UI[2:HOLD]=1, UI[3:SFSPD]=1, UI[5:FAULT_RESET]=pulse, UI[6:START]=1 -> UO[1:CMDENBL]=1, UO[3:PRG_RUN]=1 (ATLAS_MAIN.TP)');
    return ok({
      adapter: this.id,
      protocol: this.protocol,
      program: 'ATLAS_MAIN.TP',
      pose: [...this.sim.robot.poseMmDeg],
      jointsDeg: [...this.sim.robot.jointsDeg],
    });
  }

  _validatePose(pose) {
    if (!Array.isArray(pose) || pose.length !== 6) {
      return fail(ERROR_CODES.ERR_UNREACHABLE, 'Pose must be [x, y, z, w, p, r] in mm/deg.');
    }
    const [x, y, z] = pose;
    const reach = Math.hypot(x, y, z - 450);
    if (reach > ROBOT_SPEC.maxReachMm || reach < ROBOT_SPEC.minReachMm || z < ROBOT_SPEC.zMinMm || z > ROBOT_SPEC.zMaxMm) {
      return fail(ERROR_CODES.ERR_UNREACHABLE, `Target pose [${x}, ${y}, ${z}] exceeds ARC Mate 100iD reach (${ROBOT_SPEC.maxReachMm}mm).`);
    }
    return null;
  }

  _validateJoints(jointsDeg) {
    if (!Array.isArray(jointsDeg) || jointsDeg.length !== 6) {
      return fail(ERROR_CODES.ERR_JOINT_LIMIT, 'Joints must be 6-element array [J1..J6] in deg.');
    }
    for (let i = 0; i < 6; i++) {
      const [lo, hi] = ROBOT_SPEC.jointLimitsDeg[i];
      if (jointsDeg[i] < lo || jointsDeg[i] > hi) {
        return fail(ERROR_CODES.ERR_JOINT_LIMIT, `J${i + 1}=${jointsDeg[i]} deg outside [${lo}, ${hi}].`);
      }
    }
    return null;
  }

  async movej(jointsDeg, { speedPct = 50 } = {}) {
    if (!this.sim.robot.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'Robot not initialized.');
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop active.');
    const err = this._validateJoints(jointsDeg);
    if (err) return err;

    this.log('FANUC-TP', 'TX', `Write PR[1]=(J:${jointsDeg.map((v) => v.toFixed(1)).join(',')}), R[1]=1(J), R[2]=${speedPct}%, DO[101:CMD_REQ]=1`);
    this.sim.stepMotion(120);
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop triggered during movej.');

    this.sim.robot.jointsDeg = [...jointsDeg];
    // Approximate TCP update for home vs work poses
    const isHome = jointsDeg.every((v, i) => Math.abs(v - ROBOT_SPEC.homeJointsDeg[i]) < 1e-3);
    if (isHome) {
      this.sim.robot.poseMmDeg = [...ROBOT_SPEC.homePoseMmDeg];
    } else {
      this.sim.robot.poseMmDeg = [520 + jointsDeg[1] * 3, jointsDeg[0] * 5, Math.max(120, 620 - Math.abs(jointsDeg[1]) * 4), 180, 0, 0];
    }
    this.sim.robot.retracted = this.sim.isArmRetracted();

    this.log('FANUC-TP', 'RX', `DI[101:IN_POS]=1, UO[4:PAUSED]=0, joints=[${this.sim.robot.jointsDeg.join(',')}]`);
    return ok({ adapter: this.id, frame: FRAMES.JOINT, jointsDeg: [...this.sim.robot.jointsDeg], poseMmDeg: [...this.sim.robot.poseMmDeg] });
  }

  async movel(poseMmDeg, { speedMmPerSec = 100, frame = FRAMES.WORLD } = {}) {
    if (!this.sim.robot.initialized) return fail(ERROR_CODES.ERR_NOT_INITIALIZED, 'Robot not initialized.');
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop active.');
    const err = this._validatePose(poseMmDeg);
    if (err) return err;

    this.log('FANUC-TP', 'TX', `Write PR[1]=(${frame}:${poseMmDeg.map((v) => v.toFixed(1)).join(',')}), R[1]=2(L), R[2]=${speedMmPerSec}mm/s, DO[101:CMD_REQ]=1`);
    this.sim.stepMotion(80);
    if (this.sim.estopActive) return fail(ERROR_CODES.ERR_ESTOP, 'E-Stop triggered during movel.');

    this.sim.robot.poseMmDeg = [...poseMmDeg];
    this.sim.robot.retracted = this.sim.isArmRetracted();

    this.log('FANUC-TP', 'RX', `DI[101:IN_POS]=1, TCP=[${this.sim.robot.poseMmDeg.slice(0, 3).join(',')}]`);
    return ok({ adapter: this.id, frame, poseMmDeg: [...this.sim.robot.poseMmDeg], retracted: this.sim.robot.retracted });
  }

  async retract() {
    this.log('FANUC-TP', 'TX', 'Execute HOME_RETRACT.TP -> PR[1]=HOME, R[1]=1(J), R[2]=60%');
    return this.movej(ROBOT_SPEC.homeJointsDeg, { speedPct: 60 });
  }

  async hold() {
    this.log('FANUC-TP', 'UOP', 'UI[2:HOLD]=0 (Immediate Motion Pause)');
    return ok({ held: true });
  }
}
