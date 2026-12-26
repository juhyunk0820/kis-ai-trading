import {db} from './db.ts';
import {mode} from './config.ts';
import {snapshotForEvaluation} from './evaluation-snapshot.ts';
import {syntheticEvaluation} from './evaluation-fixture.ts';
import {writeFile} from 'node:fs/promises';
import {linkOutcomes,scoreOutcomes,validateResults} from './evaluation.ts';

// Only a private file is an allowed destination. stdout contains counts, never the snapshot.
if(import.meta.main){
  try {
    if(mode==='live' || !process.argv[2])throw Error('Expected paper or fixture and output file');
    const input=mode==='fixture'?syntheticEvaluation():await snapshotForEvaluation(db,mode);
    const result=scoreOutcomes(input,linkOutcomes(input));
    validateResults(input,result);
    await writeFile(process.argv[2], JSON.stringify(input), {flag:'wx',mode:0o600});
    console.log(JSON.stringify({mode,runs:result.runCount,partialHistory:result.legacyRuns,
      decisions:result.records.length,orders:input.orders.filter(o=>o.quantity).length,bars:input.prices.length}));
  } catch (e) {
    console.error('Evaluation export failed', (e as {code?:string}).code??'validation');
    process.exitCode=1;
  } finally {await db.end();}
}
