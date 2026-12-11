/**
 * Unified Hardware Abstraction Layer (HAL) Contracts & Constants
 * Level 4 — Integrated Robotic Welding System
 */

export const UNITS = Object.freeze({
  position: 'mm',
  angle: 'deg',
  linearSpeed: 'mm/s',
  jointSpeedPct: '%',
  current: 'A',
  voltageTrim: 'V',
  gasFlow: 'L/min',
  wireSpeed: 'm/min',
});

export const FRAMES = Object.freeze({
  WORLD: 'WORLD',
  TRACK: 'TRACK',
  TOOL: 'TOOL',
  JOINT: 'JOINT',
});

export const ERROR_CODES = Object.freeze({
  OK: 'OK',
  ERR_NOT_INITIALIZED: 'ERR_NOT_INITIALIZED',
  ERR_ESTOP: 'ERR_ESTOP',
  ERR_INTERLOCK: 'ERR_INTERLOCK',
  ERR_UNREACHABLE: 'ERR_UNREACHABLE',
  ERR_JOINT_LIMIT: 'ERR_JOINT_LIMIT',
  ERR_TRACK_LIMIT: 'ERR_TRACK_LIMIT',
  ERR_TRACK_TIMEOUT: 'ERR_TRACK_TIMEOUT',
  ERR_WELDER_NOT_READY: 'ERR_WELDER_NOT_READY',
  ERR_ARC_IGNITION_FAIL: 'ERR_ARC_IGNITION_FAIL',
  ERR_ARC_LOST: 'ERR_ARC_LOST',
  ERR_GAS_FAULT: 'ERR_GAS_FAULT',
  ERR_WIRE_STICK: 'ERR_WIRE_STICK',
  ERR_INVALID_RECIPE: 'ERR_INVALID_RECIPE',
  ERR_DEVICE_COMM: 'ERR_DEVICE_COMM',
});

export const STATIONS = Object.freeze({
  A: { name: 'Station A', trackMm: 500, seamStart: [650, -120, 220, 180, 0, 0], seamEnd: [650, 120, 220, 180, 0, 0] },
  B: { name: 'Station B', trackMm: 2200, seamStart: [650, -100, 240, 180, 0, 0], seamEnd: [650, 100, 240, 180, 0, 0] },
});

export const ROBOT_SPEC = Object.freeze({
  model: 'FANUC ARC Mate 100iD / R-30iB Plus',
  maxReachMm: 1441,
  minReachMm: 200,
  zMinMm: 20,
  zMaxMm: 1600,
  homeJointsDeg: [0, 0, 0, 0, -90, 0],
  homePoseMmDeg: [480, 0, 620, 180, 0, 0],
  jointLimitsDeg: [
    [-185, 185],
    [-105, 140],
    [-180, 140],
    [-190, 190],
    [-140, 140],
    [-360, 360],
  ],
});

export const TRACK_SPEC = Object.freeze({
  minMm: 0,
  maxMm: 3000,
  speedMmPerSec: 450,
  toleranceMm: 0.5,
});

export function ok(data = {}, message = 'OK') {
  return { ok: true, code: ERROR_CODES.OK, message, data };
}

export function fail(code, message, details = null) {
  return { ok: false, code, message, details };
}
