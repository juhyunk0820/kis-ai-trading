import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {atomic} from './db.ts';
import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
type ScreenItem={symbol:string;reason:string;rank?:number};
type Stage='waiting'|'failed'|'committed';
export type Screening={at:string;version:number|null;items:ScreenItem[];inputDigest?:string};
type Saved={at:string;firstAt:string;version:number|null;stage:Stage;attempts:number;message:string|null;items:ScreenItem[]};

export function screenItems(reasons:Record<string,string>,rows:{symbol:string}[]){
  const ranks=new Map(rows.map(({symbol},index)=>[symbol,index+1]));
  return Object.entries(reasons).map(([symbol,reason])=>{
    const rank=ranks.get(symbol);
    return rank?{symbol,reason:'심사 진입',rank}:{symbol,reason};
  });
}

// The caller has already committed/rolled back the trading transaction. Never retry the plan here.
export async function recordScreen(c:PoolClient,market:string,day:string,screen:Screening,stage:Stage,message:string|null){
  if(!ontologyEnabled())return;
  try{
    const {at,items,version,inputDigest}=screen;
    const fingerprint=createHash('sha256').update(JSON.stringify([version,inputDigest,items,stage,message])).digest('hex');
    await atomic(c,async tx=>{
      await tx.query("SET LOCAL lock_timeout='100ms'; SET LOCAL statement_timeout='1000ms'");
      await bindScope(tx,true);
      await tx.query(`INSERT INTO ontology_screens(market,trading_day,first_at,last_at,strategy_version,fingerprint,stage,message,items)
        VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (market,trading_day,fingerprint) DO UPDATE
        SET attempts=ontology_screens.attempts+1,last_at=greatest(ontology_screens.last_at,excluded.last_at)`,
        [market,day,at,version,fingerprint,stage,message,JSON.stringify(items)]);
    });
  }catch{
    console.warn('장전 선별 경위 저장 대기');
  }
}

export async function readScreen(c:Reader,market:string,day:string){
  const row=(await c.query<Saved>(`SELECT last_at AS at,first_at AS "firstAt",strategy_version AS version,
    stage,message,items,(sum(attempts) over ())::integer attempts
    FROM ontology_screens WHERE market=$1 AND trading_day=$2
    ORDER BY (stage='committed') DESC,last_at DESC,id LIMIT 1`,[market,day])).rows[0];
  if(!row)return null;
  const counts:Record<string,number>={};
  for(const item of row.items)counts[item.reason]=(counts[item.reason]??0)+1;
  return {...row,at:new Date(row.at).toISOString(),firstAt:new Date(row.firstAt).toISOString(),counts};
}
