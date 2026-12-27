import {registerTools,type AxTool} from './ax-registry.ts';
import {mode} from './config.ts';
import {transaction} from './db.ts';
import {ontologyEnabled,validDay,decisionKey} from './ontology.ts';
import {decisionLineage} from './ontology-lineage.ts';
import {readPlan} from './ontology-plan.ts';

type Query={market:'KR'|'US';day:string;symbol?:string;ref?:string;offset?:number};
export const ontologyToolName='decision_history';
const tool:AxTool<Query>={
  name:ontologyToolName,ownerOnly:true,ownerChatOnly:true,
  description:'거래일별 장전 심사·미선정·명시 보류와 매수·매도 제안의 실행 경위를 조회합니다. 종목 코드를 지정하거나 목록의 판단 ref로 상세 조회합니다. 다른 출처의 주문은 이 판단의 체결이 아닙니다.',
  input:{type:'object',additionalProperties:false,required:['market','day'],properties:{
    market:{type:'string',enum:['KR','US']},
    day:{type:'string',description:'거래소 현지 날짜 YYYY-MM-DD',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},
    symbol:{type:'string',pattern:'^[A-Z0-9][A-Z0-9.-]{0,11}$'},
    ref:{type:'string',maxLength:80,description:'같은 거래일의 decision 참조'},
    offset:{type:'integer',minimum:0,maximum:10000}
  }},
  async run(q,ctx){
    if(!ctx.owner||!ctx.ownerChat||ctx.strictReplay||!ontologyEnabled()||ctx.mode!==mode)
      return {error:'오너 대화의 현재 판단 조회에서만 사용할 수 있습니다.'};
    const key=decisionKey(q.ref);
    if(!validDay(q.day)||(q.ref!==undefined&&(!key||key.market!==q.market||key.day!==q.day)))
      return {error:'거래일과 판단 참조를 확인하세요.'};
    const asOf=ctx.now();
    return transaction(async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await c.query("SET LOCAL statement_timeout='3s'");
      const p=await readPlan(c,q.market,q.day);
      if(p.decidedAt&&!(Date.parse(p.decidedAt)<=+asOf))return {error:'조회 기준 시각 이후에 확정된 판단입니다.'};
      const entries=p.entries.filter(v=>(!q.symbol||v.symbol===q.symbol)&&(!q.ref||v.ref===q.ref));
      const ref=q.ref??(q.symbol&&entries.length===1?entries[0].ref:null);
      const common={sourceLabel:'장전 판단 경위 · '+p.market+' '+p.day,
        capture:p.capture,market:p.market,day:p.day,decidedAt:p.decidedAt,
        note:'미선정은 보류가 아닙니다. 주문 미확정과 미제출을 구분하고 전달 자료를 직접 인용한 것으로 간주하지 마세요.'};
      if(ref){
        if(entries.length!==1)return {error:'일치하는 판단 원본이 없습니다.'};
        const d=await decisionLineage(c,ref,asOf);
        if(!d)return {error:'판단 경위를 확인할 수 없습니다.'};
        const x=d.execution;
        return {...common,ref,symbol:d.symbol,kind:d.kind,side:d.side,blocked:d.blocked,
          proposed:d.proposed,allowed:d.allowed,delivery:d.delivery,citation:d.citation,
          verifiedReason:d.delivery==='verified'?d.reason:null,
          deliveredDocumentCount:d.delivery==='verified'?d.documents.length:null,
          asOf:d.outcomeAsOf,status:x.status,quantity:x.quantity,filled:x.filled,directed:x.directed,
          observedAt:x.observedAt,checks:x.checks.slice(0,3).map(k=>({at:k.at,status:k.status,sent:k.sent})),
          independentOrderPaths:d.otherSources.length};
      }
      const offset=q.offset??0;
      const screen=q.symbol&&p.screen&&Date.parse(p.screen.at)<=+asOf?
        p.screen.items.find(v=>v.symbol===q.symbol)?.reason:null;
      return {...common,screen:screen??null,total:entries.length,
        nextOffset:offset+10<entries.length?offset+10:null,
        rows:entries.slice(offset,offset+10).map(({ref,symbol,kind,side,proposed,allowed,blocked})=>
          ({ref,symbol,kind,side,proposed,allowed,blocked}))};
    });
  }
};
registerTools(tool);
