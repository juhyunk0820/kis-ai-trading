import type { PoolClient } from 'pg';
import type { EvaluationCapture } from './strategy.ts';
import { atomic } from './db.ts';

// Called only inside the successful plan claim. Evaluation may be unavailable
// without rolling back a legitimate plan or causing another model invocation.
export async function captureEvaluation(c: PoolClient, event: EvaluationCapture) {
  try {
    await atomic(c, async tx => {
      if (event.marker !== 'plan-' + event.market + '-' + event.day ||
          new Set(event.inputs.map(i => i.ref)).size !== event.inputs.length ||
          new Set(event.inputs.map(i => i.symbol)).size !== event.inputs.length)
        throw Error('ambiguous plan');
      await tx.query(
        'INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,$2,$3,$4)',
        [event.marker,event.market,event.day,JSON.stringify(event)]);
    });
    return true;
  } catch {
    console.warn('판단 이력 저장 누락 · ' + event.market + ' ' + event.day);
    return false;
  }
}
