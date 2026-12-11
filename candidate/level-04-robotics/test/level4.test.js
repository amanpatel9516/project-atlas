import assert from 'node:assert/strict';
import test from 'node:test';
import { ERROR_CODES, STATIONS } from '../src/hal/interfaces.js';
import { WeldCellController } from '../src/orchestrator/weld_cell_controller.js';

test('Nominal complete cycle passes with FANUC TP/UOP EtherNet/IP adapter', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, true);
  assert.equal(res.data.trackPositionMm, STATIONS.B.trackMm);
  assert.equal(ctrl.sim.welder.arcDetect, false);
  assert.equal(ctrl.sim.robot.retracted, true);
});

test('Nominal complete cycle passes with FANUC KAREL Socket adapter (zero app-logic change)', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'karel-socket' });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, true);
  assert.equal(res.data.adapter, 'fanuc-karel-socket');
  assert.equal(res.data.trackPositionMm, STATIONS.B.trackMm);
});

test('Anybus Weld Simulation bit sets ArcDetect=true with 0A actual current', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  const res = await ctrl.runCompleteCycle({
    recipe: { programNo: 112, processType: 'Pulse', currentA: 185, voltageTrimV: 0, simulation: true },
  });
  assert.equal(res.ok, true);
  const arcStartLog = ctrl.trace.find((t) => t.source === 'MIGATRONIC' && t.dir === 'ARC-START');
  assert.ok(arcStartLog.message.includes('ArcDetect=true'));
  assert.ok(arcStartLog.message.includes('I=0A'));
});

test('Mid-seam arc loss halts robot motion and asserts Anybus Quick-Stop', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  ctrl.sim.injectFaults({ arcLossAtStep: 6 });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_ARC_LOST);
  assert.equal(ctrl.sim.welder.arcDetect, false);
  assert.ok(ctrl.trace.some((t) => t.source === 'MIGATRONIC' && t.dir === 'QUICK-STOP'));
});

test('Gas pressure fault (E01-04) blocks initialization/ignition safely', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  ctrl.sim.injectFaults({ gasFaultActive: true });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_GAS_FAULT);
});

test('Wire stick after arc end is detected via Output Byte 1 Bit #4', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  ctrl.sim.injectFaults({ wireStickAfterWeld: true });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_WIRE_STICK);
});

test('Safety interlock blocks track motion while arm is not retracted', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  await ctrl.init();
  await ctrl.move_track('A');
  await ctrl.movel(STATIONS.A.seamStart);
  const res = await ctrl.move_track('B');
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_INTERLOCK);
  assert.equal(ctrl.sim.track.positionMm, STATIONS.A.trackMm);
});

test('PLC track timeout aborts cleanly', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  ctrl.sim.injectFaults({ trackTimeout: true });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_TRACK_TIMEOUT);
});

test('E-Stop during motion halts cycle immediately', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'karel-socket' });
  ctrl.sim.injectFaults({ estopAtStep: 5 });
  const res = await ctrl.runCompleteCycle();
  assert.equal(res.ok, false);
  assert.equal(res.code, ERROR_CODES.ERR_ESTOP);
});

test('Unreachable pose and joint limits are rejected before motion', async () => {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  await ctrl.init();
  const badPose = await ctrl.movel([2500, 0, 200, 180, 0, 0]);
  assert.equal(badPose.ok, false);
  assert.equal(badPose.code, ERROR_CODES.ERR_UNREACHABLE);

  const badJoint = await ctrl.movej([250, 0, 0, 0, -90, 0]);
  assert.equal(badJoint.ok, false);
  assert.equal(badJoint.code, ERROR_CODES.ERR_JOINT_LIMIT);
});
