// Only called with synthetic test schemas. No provider or application requests.
import type {Fact} from '../../src/graph-facts.ts';
import {evidenceFrame} from '../../src/graph-claims.ts';
import {mode} from '../../src/config.ts';
import {runTool} from '../../src/ax-registry.ts';
import {toolEvidence} from '../../src/ax-supervisor.ts';
export async function syntheticPair(id:'delivery'|'power'|'fill',day:string,at:Date,get:()=>Promise<Fact[]>){
  const start=performance.now();
  const raw=await runTool('decision_history',{market:'US',symbol:'NVDA',day},
    {owner:true,ownerChat:true,mode,now:()=>at});
  const a=toolEvidence('T-1',raw);
  if(!a.data)throw Error('missing baseline');
  const middle=performance.now();
  const b=evidenceFrame(await get(),at);
  const end=performance.now();
  const pair={id,asOf:at.toISOString(),a:a.data,b:b.map(f=>({id:f.id,subject:f.subject,label:f.label,value:f.value,unit:f.unit,
    path:f.path.map(p=>p.startsWith('edition:')?'edition:'+b.findIndex(x=>x.path.includes(p)):p),knownAt:f.knownAt})),
    ms:[middle-start,end-middle]};
  if(process.env.GRAPH_TEST_SAMPLES==='1')console.log('SYNTHETIC_PAIR '+Buffer.from(JSON.stringify(pair)).toString('base64'));
}
