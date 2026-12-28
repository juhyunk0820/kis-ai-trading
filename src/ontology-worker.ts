import {transaction} from './db.ts';
import {bindScope,ontologyEnabled} from './ontology.ts';
import {syncIdentities} from './ontology-identity.ts';
import {syncEditions} from './ontology-editions.ts';
import {indexPlans} from './ontology-plan.ts';
import {autoCohorts} from './comparison-cohorts.ts';
import {mode} from './config.ts';

// Run only after commits, independently of execution. No API keys, provider calls or order methods.
export async function refreshOntology(){
  if(!ontologyEnabled())return;
  return transaction(async c=>{
    await c.query("SET LOCAL lock_timeout='500ms'; SET LOCAL statement_timeout='15s'");
    if(!(await c.query('SELECT pg_try_advisory_xact_lock(4172591) AS acquired')).rows[0].acquired)return;
    await bindScope(c,true);
    await syncIdentities(c);
    if(!(await c.query('SELECT pg_try_advisory_xact_lock(4172561,6302) AS acquired')).rows[0].acquired)return;
    const count=await syncEditions(c);
    await indexPlans(c);
    await c.query(`INSERT INTO worker_state(key,value) VALUES ('ontology',$1)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=clock_timestamp()`,[JSON.stringify({count})]);
    return count;
  });
}
export function startOntology(){
  let stopped=false,timer:NodeJS.Timeout|undefined,nextComparison=0;
  async function update(){
    let delay=60_000,indexed=false;
    try{
      const changed=await refreshOntology();
      if(changed===100)delay=10_000;
      indexed=changed!=null&&changed<100;
    }catch{console.warn('금융 자료 연결 지연 · 기존 주문·대사 경로 유지');}
    if(!stopped&&indexed&&mode==='paper'&&Date.now()>=nextComparison){
      try{
        await transaction(async c=>{
          await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          await c.query("SET LOCAL lock_timeout='500ms'; SET LOCAL statement_timeout='15s'");
          if((await c.query('SELECT pg_try_advisory_xact_lock(4172592) AS acquired')).rows[0].acquired)
            await autoCohorts(c,await bindScope(c),new Date());
        });
        nextComparison=Date.now()+15*60_000;
      }catch{console.warn('장기 비교 고정 지연 · 다음 주기에 재시도');}
    }
    if(!stopped)timer=setTimeout(()=>{active=update()},delay);
  }
  let active=ontologyEnabled()?update():Promise.resolve();
  return async()=>{stopped=true;clearTimeout(timer);await active};
}
