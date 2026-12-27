import {transaction} from './db.ts';
import {bindScope,ontologyEnabled} from './ontology.ts';
import {syncIdentities} from './ontology-identity.ts';
import {syncEditions} from './ontology-editions.ts';
import {indexPlans} from './ontology-plan.ts';

// Run only after commits, independently of execution. No API keys, provider calls or order methods.
export async function refreshOntology(){
  if(!ontologyEnabled())return;
  return transaction(async c=>{
    await c.query("SET LOCAL lock_timeout='500ms'; SET LOCAL statement_timeout='15s'");
    if(!(await c.query('SELECT pg_try_advisory_xact_lock(4172591) AS acquired')).rows[0].acquired)return;
    await bindScope(c,true);
    await syncIdentities(c);
    const count=await syncEditions(c);
    await indexPlans(c);
    await c.query(`INSERT INTO worker_state(key,value) VALUES ('ontology',$1)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=clock_timestamp()`,[JSON.stringify({count})]);
    return count;
  });
}
export function startOntology(){
  let stopped=false,timer:NodeJS.Timeout|undefined;
  async function update(){
    let delay=60_000;
    try{
      const changed=await refreshOntology();
      if(changed===100)delay=10_000;
    }catch{console.warn('금융 자료 연결 지연 · 기존 주문·대사 경로 유지');}
    if(!stopped)timer=setTimeout(()=>{active=update()},delay);
  }
  let active=ontologyEnabled()?update():Promise.resolve();
  return async()=>{stopped=true;clearTimeout(timer);await active};
}
