import type {Pool} from 'pg';
import type {EvaluationInput} from './evaluation-types.ts';
import {loadPortfolio} from './evaluation-nav.ts';
import {freezeCalendar} from './evaluation-calendar.ts';
import {loadEvaluationData} from './evaluation-data.ts';
import {bindScope} from './ontology.ts';

// Same snapshot for legacy migration checks, the internal evaluator and Airflow.
// Never initialise the schema from this path. Supports a v0.3.0 read replica.
export async function snapshotForEvaluation(pool:Pool,mode:EvaluationInput['mode']):Promise<EvaluationInput>{
  const c=await pool.connect();
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query("SET LOCAL statement_timeout='15s'");
    const {rows:[env]}=await c.query('SELECT mode,transaction_timestamp() AS at FROM account_environment');
    if(env.mode!==mode)throw Error('Evaluation account mismatch');
    const asOf=env.at.toISOString();
    const data=await loadEvaluationData(c,asOf);
    const reviews=mode==='paper'&&(await c.query("SELECT to_regclass('daily_nav_reviews') IS NOT NULL AS ready")).rows[0].ready;
    const portfolio=await loadPortfolio(c,asOf,reviews?await bindScope(c):undefined);
    await c.query('COMMIT');
    return {schema:1,mode,asOf,calendar:freezeCalendar(asOf),portfolio,...data};
  } catch (e) {
    await c.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally {
    c.release();
  }
}
