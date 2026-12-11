/**
 * Unified Workcell Orchestrator (Runs on Raspberry Pi)
 *
 * Exposes high-level commands (`init`, `move_track`, `movej`, `movel`, `weld`, `retract`)
 * over interchangeable FANUC robot adapters, PLC track adapter, and Migatronic Anybus adapter.
 * Enforces sequential safety interlocks and coordinated arc-feedback monitoring during seam motion.
 */

import { ERROR_CODES, FRAMES, STATIONS, fail, ok } from '../hal/interfaces.js';
import { FanucKarelSocketAdapter } from '../adapters/fanuc_karel_adapter.js';
import { FanucTpUopAdapter } from '../adapters/fanuc_tp_adapter.js';
import { MigatronicAnybusAdapter } from '../adapters/migatronic_anybus_adapter.js';
import { PlcTrackAdapter } from '../adapters/plc_track_adapter.js';
import { WorkcellSimulator } from '../sim/workcell_sim.js';

export class WeldCellController {
  constructor({ adapterMode = 'tp-uop' } = {}) {
    this.sim = new WorkcellSimulator();
    this.trace = [];
    this.logger = (source, dir, message) => {
      this.trace.push({
        seq: this.trace.length + 1,
        simTimeMs: this.sim.simTimeMs,
        source,
        dir,
        message,
      });
    };

    this.track = new PlcTrackAdapter(this.sim, this.logger);
    this.welder = new MigatronicAnybusAdapter(this.sim, this.logger);
    this.setRobotAdapter(adapterMode);
  }

  setRobotAdapter(mode) {
    this.adapterMode = mode;
    if (mode === 'karel-socket') {
      this.robot = new FanucKarelSocketAdapter(this.sim, this.logger);
    } else {
      this.robot = new FanucTpUopAdapter(this.sim, this.logger);
    }
    this.logger('ORCH', 'CFG', `Active robot adapter: ${this.robot.id} (${this.robot.protocol})`);
  }

  async init() {
    this.logger('ORCH', 'CMD', 'init()');
    const r = await this.robot.init();
    if (!r.ok) return r;
    const t = await this.track.init();
    if (!t.ok) return t;
    const w = await this.welder.init();
    if (!w.ok) return w;

    return ok({
      robot: r.data,
      track: t.data,
      welder: w.data,
    }, 'All workcell subsystems initialized.');
  }

  async move_track(target) {
    const targetMm = typeof target === 'string' && STATIONS[target.toUpperCase()]
      ? STATIONS[target.toUpperCase()].trackMm
      : Number(target);

    this.logger('ORCH', 'CMD', `move_track(${target} -> ${targetMm} mm)`);
    return this.track.moveTo(targetMm);
  }

  async movej(jointsDeg, opts = {}) {
    this.logger('ORCH', 'CMD', `movej([${jointsDeg.join(',')}], speedPct=${opts.speedPct ?? 50})`);
    return this.robot.movej(jointsDeg, opts);
  }

  async movel(poseMmDeg, opts = {}) {
    this.logger('ORCH', 'CMD', `movel([${poseMmDeg.join(',')}], speed=${opts.speedMmPerSec ?? 100}mm/s, frame=${opts.frame ?? FRAMES.WORLD})`);
    return this.robot.movel(poseMmDeg, opts);
  }

  async retract() {
    this.logger('ORCH', 'CMD', 'retract()');
    return this.robot.retract();
  }

  /**
   * Execute a coordinated linear seam weld:
   *   1. Configure Migatronic recipe over Anybus EtherNet/IP
   *   2. Ignite arc & verify ArcDetect + ProcessActive
   *   3. Interpolate linear seam motion while polling arc feedback at every step
   *   4. On mid-seam arc loss or E-Stop: immediately halt robot motion + assert Quick-Stop
   *   5. End arc cleanly and verify no WireStick
   */
  async weld(recipe, seamEndPose, { speedMmPerSec = 12, segments = 4 } = {}) {
    this.logger('ORCH', 'CMD', `weld(P${recipe.programNo ?? 112}, ${recipe.currentA ?? 180}A, end=[${seamEndPose.slice(0, 3).join(',')}])`);

    const cfg = await this.welder.configureRecipe(recipe);
    if (!cfg.ok) return cfg;

    const startPose = [...this.sim.robot.poseMmDeg];
    const ign = await this.welder.arcStart();
    if (!ign.ok) return ign;

    for (let s = 1; s <= segments; s++) {
      const alpha = s / segments;
      const wp = startPose.map((v, idx) => Number((v + (seamEndPose[idx] - v) * alpha).toFixed(2)));
      const mv = await this.robot.movel(wp, { speedMmPerSec, frame: FRAMES.WORLD });
      if (!mv.ok) {
        await this.welder.quickStop();
        return mv;
      }

      const fb = await this.welder.pollFeedback();
      this.logger('ORCH', 'ARC-MON', `Seg ${s}/${segments}: ArcDetect=${fb.arcDetect}, I=${fb.actualCurrentA}A, V=${fb.actualVoltageV}V, Err=${fb.errorString}`);
      if (!fb.arcDetect || fb.gasFault || fb.hasError) {
        await this.robot.hold();
        await this.welder.quickStop();
        return fail(
          fb.gasFault ? ERROR_CODES.ERR_GAS_FAULT : ERROR_CODES.ERR_ARC_LOST,
          `Mid-seam arc fault at segment ${s}/${segments} (${fb.errorString}). Motion halted and Quick-Stop asserted.`,
          fb,
        );
      }
    }

    const endRes = await this.welder.arcEnd();
    if (!endRes.ok) return endRes;

    return ok({
      segmentsCompleted: segments,
      endPose: [...this.sim.robot.poseMmDeg],
      welder: endRes.data,
    }, 'Seam weld completed cleanly.');
  }

  /**
   * Complete Baseline Cycle:
   *   Init -> Track Station A -> Approach Seam -> Weld Seam -> Retract -> Track Station B
   */
  async runCompleteCycle({ recipe = { programNo: 112, processType: 'Pulse', currentA: 185, voltageTrimV: 0.4, simulation: false } } = {}) {
    const steps = [];
    const runStep = async (name, fn) => {
      const res = await fn();
      steps.push({ step: name, ok: res.ok, code: res.code, message: res.message });
      if (!res.ok) throw Object.assign(new Error(res.message), { code: res.code, res });
      return res;
    };

    try {
      await runStep('1. Initialize Devices', () => this.init());
      await runStep('2. Move Track to Station A (500mm)', () => this.move_track('A'));
      const approachPose = [STATIONS.A.seamStart[0], STATIONS.A.seamStart[1], STATIONS.A.seamStart[2] + 120, 180, 0, 0];
      await runStep('3. Approach Above Seam', () => this.movel(approachPose, { speedMmPerSec: 250 }));
      await runStep('4. Descend to Seam Start', () => this.movel(STATIONS.A.seamStart, { speedMmPerSec: 80 }));
      await runStep('5. Coordinated Seam Weld', () => this.weld(recipe, STATIONS.A.seamEnd, { speedMmPerSec: 12, segments: 4 }));
      await runStep('6. Retract Arm to Safe Home', () => this.retract());
      await runStep('7. Move Track to Station B (2200mm)', () => this.move_track('B'));

      return ok({
        adapter: this.robot.id,
        simTimeMs: this.sim.simTimeMs,
        trackPositionMm: this.sim.track.positionMm,
        robotPoseMmDeg: this.sim.robot.poseMmDeg,
        steps,
        traceCount: this.trace.length,
      }, 'Complete simulated welding cycle succeeded.');
    } catch (err) {
      return fail(err.code || ERROR_CODES.ERR_DEVICE_COMM, err.message, {
        adapter: this.robot.id,
        simTimeMs: this.sim.simTimeMs,
        steps,
        traceCount: this.trace.length,
      });
    }
  }
}
