// Local fixtures only. Run with --save to materialize the measured p95 and regression digest.
import {readFileSync,writeFileSync} from 'node:fs';
import {offlineComparison} from '../src/graph-bench-offline.ts';
const cases=JSON.parse(readFileSync(new URL('../docs/design-notes/v0.7.0/cases.json',import.meta.url),'utf8'));
const result=offlineComparison(cases);
if(process.argv[2]==='--save')writeFileSync(new URL('../eval/graph-offline.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
const {acceptance,...stats}=result;
console.log({...stats,linked:acceptance.length});
