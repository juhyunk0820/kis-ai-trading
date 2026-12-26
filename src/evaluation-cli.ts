import { readFile } from 'node:fs/promises';
import { advanceEvaluation, freezeInputs } from './evaluation-store.ts';
import { formula } from './evaluation.ts';

// node src/evaluation-cli.ts (run|freeze_inputs) <private-directory> <snapshot.json>
// node src/evaluation-cli.ts <next-stage> <private-directory> <revision>
const stages = ['link_outcomes', 'score_horizons', 'validate_results', 'publish_revision'];

async function main() {
  const [stage, directory, arg, ...extra] = process.argv.slice(2);
  if (!directory || !arg || extra.length) throw Error('Invalid arguments');
  let revision = arg;
  if (stage === 'run' || stage === 'freeze_inputs') {
    revision = await freezeInputs(directory, JSON.parse(await readFile(arg, 'utf8')));
    if (stage === 'run')
      for (const step of stages) await advanceEvaluation(directory, revision, step);
  } else if (stages.includes(stage)) {
    await advanceEvaluation(directory, revision, stage);
  } else {
    throw Error('Invalid stage');
  }
  process.stdout.write(JSON.stringify({ stage, revision, formula }) + '\n');
}

if (import.meta.main) {
  main().catch(() => {
    // JSON parse errors and filesystem errors can contain sensitive values.
    console.error('Evaluation stage failed. Check the stage, input and private workspace.');
    process.exitCode = 1;
  });
}
