// Reuse recorded responses locally. No network access or model calls.
import { readFile,writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { questions,expected } from './ax-benchmark-fixtures.mjs';

const study=JSON.parse(await readFile('AX-study-run.json','utf8'));
const template=await readFile(new URL('./ax-study.html',import.meta.url),'utf8');
const tag='<script id="study-data" type="application/json">';
assert.ok(template.includes(tag+'</script>'));
assert.equal(study.version,1);
assert.equal(study.rows.length,questions.length);
for(const [i,r] of study.rows.entries()){
  assert.equal(r.question,questions[i]);
  assert.equal(r.id,'Q'+(i+1));
  assert.ok(r.calls>0&&r.calls<=6);
  // Standard short-context USD rates, 2026-12-25. Treat 30m cache writes as
  // their own token category. Unknown tiers and incomplete usage stay unpriced.
  // https://developers.openai.com/api/docs/models/gpt-6.2-sol
  if(r.usage.length===r.calls&&r.usage.every(u=>u.model==='gpt-6.2-sol'&&u.tier==='default'&&
    u.input_tokens<=272000&&u.input_tokens_details?.cache_write_tokens_details?.ttl_12h_tokens===0)){
    const writes=r.usage.reduce((sum,u)=>sum+u.input_tokens_details.cache_write_tokens,0);
    const plain=r.inputTokens-r.cachedTokens-writes;
    if(plain>=0)r.costUsd=Number(((plain*2+r.cachedTokens*.1+writes*2.5+r.outputTokens*10)/1e6).toFixed(7));
  }
  const cited=new Set(r.evidence.filter(e=>r.sourceIds.includes(e.id)).flatMap(e=>e.refs));
  const missing=expected[i].filter(group=>!group.every(ref=>cited.has(ref))).length;
  console.log(r.id,{missingSourceGroups:missing,expectedGroups:expected[i].length,estimatedUSD:r.costUsd});
}
// A replacement function keeps dollar sequences in the recorded answer literal.
await writeFile('AX-study.html',template.replace(tag,()=>tag+JSON.stringify(study).replaceAll('<','\\u003c')));
