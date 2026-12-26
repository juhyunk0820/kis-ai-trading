// The CLI uses only frozen synthetic records. Start real model comparisons from
// the owner UI, with a scoped grant and per-send cost reservations.
import {runPairs} from '../src/quality-pairs.ts';
import {compareMetrics} from '../src/quality-metrics.ts';
import {questionList,setVersion} from '../src/quality-cases.ts';
import {writeFile} from 'node:fs/promises';
const args=process.argv.slice(2);
const opt=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
const only=opt('--only')?.split(',');
const ids=questionList().map(q=>q.id).filter(id=>!only||only.includes(id));
if(!ids.length)throw Error('질문 ID를 확인하세요.');
const attempts=runPairs().filter(t=>ids.includes(t.id));
const summary=compareMetrics(attempts,ids);
const arm=args.includes('--baseline')?'A':'B';
const result={kind:'synthetic-replay',setVersion,arm,summary,rows:attempts.filter(t=>t.arm===arm)};
if(opt('--out'))await writeFile(opt('--out'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
console.log(JSON.stringify({kind:result.kind,arm,summary},null,2));
