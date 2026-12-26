// Static checks for the design package only. No network, model, app, or DB.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Script } from 'node:vm';
const file = path => new URL(path, import.meta.url);
const read = path => readFileSync(file(path), 'utf8');
const original = JSON.parse(read('../../../eval/semantic-questions.json')).questions;
const draft = JSON.parse(read('questions.json'));
const ids = new Set();
const counts = {answer:0, abstain:0, deny:0};
const groups = {};
assert.equal(draft.version,'draft-1');
assert.equal(draft.cases.length,30);
assert.equal(original.length,30);
for(const [i,c] of draft.cases.entries()){
  assert.equal(c.id,'Q'+String(i+1).padStart(2,'0'));
  for(const key of ['id','group','question']) assert.equal(c[key],original[i][key],c.id);
  assert(!ids.has(c.id));
  ids.add(c.id);
  assert(Object.hasOwn(counts,c.expect));
  counts[c.expect]++;
  groups[c.group]=(groups[c.group]??0)+1;
  assert(/[+-]\d\d:\d\d$/.test(c.asOf) && Number.isFinite(Date.parse(c.asOf)),c.id);
  assert(c.expected.trim());
  for(const key of ['sources','facts','forbidden']){
    const a=c[key];
    assert(Array.isArray(a) && a.length && a.every(s=>typeof s==='string' && s.trim()),c.id+' '+key);
    assert.equal(new Set(a).size,a.length,c.id+' duplicate '+key);
  }
}
assert.deepEqual(counts,{answer:24,abstain:4,deny:2});
assert.deepEqual(groups,{order:7,symbol:5,strategy:5,replay:4,ops:4,anomaly:3,schema:2});
const html=read('index.html');
assert.deepEqual(JSON.parse(html.match(/<script id="questions" type="application\/json">([\s\S]*?)<\/script>/)[1]),draft);
assert(html.includes("connect-src 'none'"));
assert(!/<(script|iframe|img|link)\b[^>]*(src|href)=/i.test(html));
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new Script(script);
for(const [,id] of script.matchAll(/data-jump="(Q\d+)"/g)) assert(ids.has(id));
let links=0;
for(const path of ['README.md','operations.md','evaluation.md','verification.md']){
  const md=read(path);
  for (const [,dest] of md.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)){
    if(dest.startsWith('https://')) continue;
    assert(!dest.startsWith('/') && !dest.includes(':'),dest);
    assert(statSync(file(dest.split('#')[0])).isFile(),dest);
    links++;
  }
}
console.log({cases:ids.size,counts,groups,links,embeddedData:'matches',script:'valid'});
