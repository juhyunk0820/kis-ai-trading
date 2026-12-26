import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { linkOutcomes, scoreOutcomes } from '../src/evaluation.ts';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';

const web = (file:string) => readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
const app = web('app.js');
const source = app.slice(0,app.indexOf('const input = ')) + '\n' + web('evaluation.js') + '\nevaluationView';
const fixture = () => {
  const input = syntheticEvaluation();
  const result = scoreOutcomes(input,linkOutcomes(input));
  return {...result,total:result.records.length,offset:0,revision:'abcd'.repeat(16),stale:false};
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function browser(request:(path:string) => Promise<unknown>, owner=true) {
  const listeners: Record<string,(event:unknown) => void> = {};
  const root = {
    innerHTML:'', replaceChildren(){this.innerHTML='';}, querySelector(){return null;},
    addEventListener(name:string, fn:(event:unknown)=>void){listeners[name]=fn;},
  };
  const snapshot = {canManageStrategy:owner,mode:'fixture'};
  const view = runInNewContext(source,{request,snapshot,URLSearchParams,document:{getElementById:()=>root}});
  const click = (dataset:Record<string,string>) => listeners.click({target:{closest:()=>({dataset})}});
  const filter = (key:string,value:string) => listeners.change({target:{dataset:{evFilter:key},value}});
  return {view,root,click,filter};
}

test('평가 화면은 오너만 조회하며 로그아웃 뒤 도착한 결과를 폐기한다', async () => {
  let calls = 0;
  const guest = browser(async () => { calls++; return fixture(); },false);
  await guest.view.open();
  assert.equal(calls,0);
  const owner = browser(async () => fixture());
  const pending = owner.view.open();
  owner.view.reset();
  await pending;
  assert.equal(owner.root.innerHTML,'');
});

test('판단 추적은 근거와 실현손익을 분리하고, 조회 시 서버의 문자열을 실행하지 않는다', async () => {
  const data = fixture();
  const paths:string[] = [];
  const apple = data.records.findIndex(r => r.symbol==='AAPL');
  data.records[apple].reason = '<img src=x onerror=alert(1)>';
  data.records[apple].evidence = ['<script>unsafe</script>'];
  data.groups[0].model = '<script>unsafe</script>';
  const {root,view,click,filter} = browser(async path => { paths.push(path); return data; });
  await view.open();
  click({evIndex:String(apple)});
  assert.match(root.innerHTML,/합성 예시/);
  assert.match(root.innerHTML,/\+7\.00%p/);
  assert.match(root.innerHTML,/-26 USD/);
  assert.match(root.innerHTML,/&lt;img/);
  assert.doesNotMatch(root.innerHTML,/<img|<script>/);
  click({evH:'20'});
  assert.match(root.innerHTML,/20일 평가/);
  click({evIndex:String(data.records.findIndex(r => r.kind==='unselected'))});
  assert.match(root.innerHTML,/명시적 보류 기록이 없습니다/);
  assert.doesNotMatch(root.innerHTML,/체결가 기준 방향 성과/);
  click({evTab:'stats'});
  assert.match(root.innerHTML,/평가 가능한 건수/);
  assert.doesNotMatch(root.innerHTML,/<script>/);
  assert.equal(paths.length,1);
  click({evTab:'trace'});
  filter('market','US');
  await tick();
  filter('kind','hold');
  await tick();
  click({evPage:'1'});
  await tick();
  const query = new URL(paths.at(-1)!,'https://example.test').searchParams;
  assert.deepEqual([query.get('market'),query.get('kind'),query.get('offset'),query.get('revision')],['US','hold','50',data.revision]);
  click({evReload:''});
  await tick();
  assert.equal(paths.at(-1),'/api/evaluations?offset=0&limit=50&market=US&kind=hold');
});

test('평가가 비어 있거나 지연·실패한 경우와 평가본 교체를 구별한다', async () => {
  const data = fixture();
  const cases = [
    [{...data,stale:true},/직전 성공본/],
    [{...data,runCount:0,records:[]},/저장된 판단이 없습니다/],
    [{...data,total:0,records:[]},/필터 초기화/],
    [{status:503},/첫 평가를 불러오지 못했습니다/],
    [{status:409},/새 평가본/],
    [{status:403},/오너 로그인/],
  ] as const;
  for (const [result,expected] of cases) {
    const {view,root} = browser(async () => { if ('status' in result) throw result; return result; });
    await view.open();
    assert.match(root.innerHTML,expected);
  }
});
