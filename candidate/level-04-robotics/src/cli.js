/**
 * Level 4 — Integrated Robotic Welding System CLI (Raspberry Pi Entry Point)
 *
 * Usage:
 *   node src/cli.js run-cycle [--adapter tp-uop|karel-socket] [--fault none|arc-loss|gas-fault|interlock|track-timeout|wire-stick|estop] [--sim-weld] [--save-trace]
 *   node src/cli.js interactive
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { STATIONS } from './hal/interfaces.js';
import { WeldCellController } from './orchestrator/weld_cell_controller.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { cmd: argv[2] || 'run-cycle', adapter: 'tp-uop', fault: 'none', simWeld: false, saveTrace: false };
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adapter' && argv[i + 1]) args.adapter = argv[++i];
    else if (a === '--fault' && argv[i + 1]) args.fault = argv[++i];
    else if (a === '--sim-weld') args.simWeld = true;
    else if (a === '--save-trace') args.saveTrace = true;
  }
  return args;
}

function applyFaultPreset(ctrl, fault) {
  switch (fault) {
    case 'arc-loss':
      ctrl.sim.injectFaults({ arcLossAtStep: 6 });
      break;
    case 'gas-fault':
      ctrl.sim.injectFaults({ gasFaultActive: true });
      break;
    case 'wire-stick':
      ctrl.sim.injectFaults({ wireStickAfterWeld: true });
      break;
    case 'track-timeout':
      ctrl.sim.injectFaults({ trackTimeout: true });
      break;
    case 'estop':
      ctrl.sim.injectFaults({ estopAtStep: 5 });
      break;
    default:
      break;
  }
}

async function saveTraceFile(ctrl, label) {
  const logsDir = path.resolve(__dirname, '..', 'logs');
  await fs.mkdir(logsDir, { recursive: true });
  const filePath = path.join(logsDir, `trace_${label}_${ctrl.adapterMode}.json`);
  await fs.writeFile(filePath, JSON.stringify({ adapter: ctrl.robot.id, trace: ctrl.trace }, null, 2) + '\n', 'utf8');
  return filePath;
}

async function runInteractive() {
  const ctrl = new WeldCellController({ adapterMode: 'tp-uop' });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'atlas-weld> ' });
  console.log('ATLAS Level 4 Welding CLI (Interactive). Commands: init, move_track <A|B|mm>, movel <x,y,z>, weld, retract, switch <tp-uop|karel-socket>, status, trace, exit');
  rl.prompt();

  rl.on('line', async (line) => {
    const parts = line.trim().split(/\s+/);
    const cmd = parts[0];
    try {
      if (cmd === 'exit' || cmd === 'quit') {
        rl.close();
        return;
      } else if (cmd === 'init') {
        console.log(await ctrl.init());
      } else if (cmd === 'move_track') {
        console.log(await ctrl.move_track(parts[1] || 'A'));
      } else if (cmd === 'movel') {
        const coords = (parts[1] || '650,-120,220').split(',').map(Number);
        console.log(await ctrl.movel([coords[0], coords[1], coords[2], 180, 0, 0]));
      } else if (cmd === 'weld') {
        console.log(await ctrl.weld({ programNo: 112, processType: 'Pulse', currentA: 185, voltageTrimV: 0.4 }, STATIONS.A.seamEnd));
      } else if (cmd === 'retract') {
        console.log(await ctrl.retract());
      } else if (cmd === 'switch') {
        ctrl.setRobotAdapter(parts[1] || 'karel-socket');
        console.log({ adapter: ctrl.robot.id });
      } else if (cmd === 'status') {
        console.log({ track: ctrl.sim.track, robot: ctrl.sim.robot, welder: ctrl.sim.welder });
      } else if (cmd === 'trace') {
        for (const t of ctrl.trace.slice(-15)) {
          console.log(`[${t.seq} @ ${t.simTimeMs}ms] ${t.source} ${t.dir}: ${t.message}`);
        }
      } else if (cmd) {
        console.log('Unknown command.');
      }
    } catch (e) {
      console.error('Error:', e.message);
    }
    rl.prompt();
  });
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.cmd === 'interactive') {
    await runInteractive();
    return;
  }

  const ctrl = new WeldCellController({ adapterMode: args.adapter });
  applyFaultPreset(ctrl, args.fault);

  let result;
  if (args.fault === 'interlock') {
    await ctrl.init();
    await ctrl.move_track('A');
    await ctrl.movel(STATIONS.A.seamStart);
    // Intentionally attempt track move while arm is in weld zone (not retracted)
    result = await ctrl.move_track('B');
  } else {
    result = await ctrl.runCompleteCycle({
      recipe: { programNo: 112, processType: 'Pulse', currentA: 185, voltageTrimV: 0.4, simulation: args.simWeld },
    });
  }

  console.log('\n=== ATLAS LEVEL 4 — INTEGRATED WELDING WORKCELL CLI ===');
  console.log(`Adapter : ${ctrl.robot.id} (${ctrl.robot.protocol})`);
  console.log(`Fault   : ${args.fault}`);
  console.log(`Result  : ${result.ok ? 'PASS' : 'FAULT_HANDLED'} (${result.code}) — ${result.message}`);
  console.log(`SimTime : ${ctrl.sim.simTimeMs} ms | Trace Entries: ${ctrl.trace.length}`);
  console.log('\n--- Command & Feedback Trace (Summary) ---');
  for (const t of ctrl.trace) {
    console.log(`  #${String(t.seq).padStart(2, '0')} [${String(t.simTimeMs).padStart(5, ' ')}ms] ${t.source.padEnd(11)} ${t.dir.padEnd(9)} ${t.message}`);
  }

  if (args.saveTrace) {
    const saved = await saveTraceFile(ctrl, args.fault);
    console.log(`\nSaved trace to: ${saved}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
