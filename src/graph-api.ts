import {readFileSync} from 'node:fs';
import {graphFlags,readGraph} from './graph-read.ts';
import {mode,credentials} from './config.ts';
import {db} from './db.ts';
import {assignedModel} from './quality-assignment.ts';
import {embeddingModel} from './model.ts';

const comparison=JSON.parse(readFileSync(new URL('../eval/graph-results.json',import.meta.url),'utf8'));
export async function graphApi(path:'graph'|'preview',method:string,body:Record<string,unknown>,session:{token:string;owner:()=>boolean}){
  const deny={status:403,body:{error:'오너 인증과 모의 환경이 필요합니다.'}};
  const flags=graphFlags();
  if(!session.owner()||!session.token||(!flags.read&&!flags.preview))return deny;
  if(method==='GET'&&path==='graph'){
    let paid=false,embedding=false;
    if(mode==='paper'){
      const key=(await credentials()).openai;
      if(key?.model&&key.apiKey){
        const models=await Promise.all([assignedModel('ax_read',key.model),assignedModel('portfolio_report',key.model)]);
        const {rows}=await db.query('SELECT model FROM ai_prices WHERE input_per_m>0 AND cached_per_m>=0 AND (output_per_m>0 OR model=$1)',[embeddingModel]);
        paid=models.every(model=>rows.some(r=>r.model===model));
        embedding=rows.some(r=>r.model===embeddingModel);
      }
    }
    return session.owner()?{status:200,body:{...flags,paid,embedding,comparison}}:deny;
  }
  if(method!=='POST')return {status:405,body:{error:'조회 방식이 올바르지 않습니다.'}};
  const result=await readGraph(body,path==='preview',session);
  return session.owner()?{status:result.status==='conflict'?409:200,body:result}:deny;
}
