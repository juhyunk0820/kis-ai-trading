import test from 'node:test';
import assert from 'node:assert/strict';
import { askModel, askModelWithTools, embedTexts, embeddingDims, embeddingModel, setModelRouting,
  type ModelKey, type ModelRouting, type SendRequest, type SendUsage } from '../src/model.ts';

const key={apiKey:'test-only',model:'default'};
const experiment={id:'diagnostic',model:'candidate',maxOutputTokens:1800};
const ask=(fetcher:typeof fetch, k:ModelKey=key)=>askModel(k,'ax_answer',{},'읽기',{},fetcher);
const tools=(fetcher:typeof fetch)=>askModelWithTools(key,'ax_answer',{},'읽기',{},
  [{name:'read',description:'자료',parameters:{}}],async()=>'질문 근거'.repeat(500),{maxRounds:1,fetcher});
const ok=(usage:unknown={input_tokens:40,output_tokens:5,input_tokens_details:{cached_tokens:3}})=>
  Response.json({status:'completed',usage,output:[{type:'message',content:[{type:'output_text',text:'{"answer":"확인"}'}]}]});
function setup(overrides:Partial<ModelRouting>={}) {
  const held:SendRequest[]=[],finished:[string,SendUsage|null][]=[],records:string[]=[],traces:string[]=[],tasks:string[]=[];
  setModelRouting({
    async model(task){tasks.push(task);return 'managed-'+tasks.length},
    async beforeSend(r){held.push(r)},
    async settle(id,u){finished.push([id,u])},
    async record(r){records.push(r.model)},
    async trace(task,fn){traces.push(task);return fn()},
    ...overrides,
  });
  return {held,finished,records,traces,tasks};
}
test.afterEach(()=>setModelRouting(null));

test('라우팅 실패, 예산 거절, 불완전한 승인 훅에는 요청을 전송하지 않는다',async()=>{
  let sends=0;
  const send=async()=>{sends++;return ok()};
  setup({model:async()=>{throw Error('routing')}});
  await assert.rejects(ask(send),/routing/);
  const {finished,records}=setup({beforeSend:async()=>{throw Error('limit')}});
  await assert.rejects(ask(send),/limit/);
  await assert.rejects(embedTexts(key,'kb_query',['근거'],send),/limit/);
  assert.equal(records.length,0);
  assert.equal(finished.length,0);
  setup({settle:undefined});
  await assert.rejects(ask(send));
  await assert.rejects(embedTexts(key,'kb_query',['근거'],send));
  assert.equal(sends,0);
});

test('첫 400 및 도구 후속 전송마다 동일 모델로 새 예약을 생성한다',async()=>{
  const {held,finished,tasks}=setup();
  let sends=0;
  await tools(async (_url,init)=>{
    const json=String(init?.body),body=JSON.parse(json);
    const req=held[sends++];
    assert.equal(req.model,'managed-1');
    assert.equal(req.model,body.model);
    assert.equal(body.max_output_tokens,req.outputUpper);
    assert.ok(req.inputUpper>Buffer.byteLength(json,'utf8'));
    assert.equal(finished.length,sends-1);
    if(sends===1)return Response.json({error:{code:'invalid_value'}},{status:400});
    if(sends===2)return Response.json({status:'completed',output:[{type:'function_call',call_id:'1',name:'read'}]});
    return ok();
  });
  assert.deepEqual(tasks,['ax_answer']);
  assert.equal(sends,3);
  assert.ok(held[2].inputUpper>held[1].inputUpper);
  assert.equal(new Set(held.map(r=>r.requestId)).size,3);
  assert.deepEqual(finished.map(f=>f[0]),held.map(r=>r.requestId));
  assert.deepEqual(finished.map(f=>f[1]),[null,null,{inputTokens:40,outputTokens:5,cachedTokens:3}]);
});

test('실험 모델은 별도 예약을 요구하고 운영 조회·기록과 분리한다',async()=>{
  const exp={...key,experiment};
  let sends=0;
  const send:typeof fetch=async (_url,init)=>{
    sends++;
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,experiment.model);
    assert.equal(body.max_output_tokens,1800);
    return ok();
  };
  await assert.rejects(ask(send,exp));
  setup({beforeSend:async()=>({uncapped:true})});
  await assert.rejects(ask(send,exp));
  const {held,finished,tasks,records,traces}=setup();
  await ask(send,exp);
  assert.equal(sends,1);
  assert.equal(held[0].experimentId,experiment.id);
  assert.equal(held[0].outputUpper,1800);
  assert.equal(finished.length,1);
  assert.deepEqual([tasks,records,traces],[[],[],[]]);
  await assert.rejects(embedTexts(exp,'kb_query',['근거'],send));
  assert.equal(sends,1);
});

test('입력 전용 임베딩은 전송 전에 예약하고 사용량 누락 및 통신 실패를 미확정 처리한다',async()=>{
  const {held,finished}=setup();
  await embedTexts(key,'kb_query',['조건'],async()=>{
    assert.equal(held[0].model,embeddingModel);
    assert.equal(held[0].outputUpper,0);
    return Response.json({data:[{index:0,embedding:Array(embeddingDims).fill(0)}],usage:{prompt_tokens:12}});
  });
  await ask(async()=>ok({output_tokens:2}));
  await ask(async()=>ok({input_tokens:4,output_tokens:3,input_tokens_details:{cached_tokens:8}}));
  await assert.rejects(ask(async()=>{throw Error('timeout')}));
  assert.deepEqual(finished.map(f=>f[1]),[{inputTokens:12,outputTokens:0},null,null,null]);
});

test('정산 오류가 발생해도 성공 응답을 유지하고 400은 재시도하지 않는다',async()=>{
  let sends=0,settled=0;
  setup({async settle(){settled++;throw Error('DB')}});
  assert.deepEqual(await ask(async()=>{sends++;return ok()}),{answer:'확인'});
  await assert.rejects(tools(async()=>{sends++;return Response.json({},{status:400})}),/정산/);
  assert.equal(sends,2);
  assert.equal(settled,2);
});

test('운영 예산 비설정 응답은 기존 모델의 출력 범위를 유지한다',async()=>{
  const {finished}=setup({beforeSend:async()=>({uncapped:true})});
  await ask(async(_url,init)=>{
    assert.equal(JSON.parse(String(init?.body)).max_output_tokens,undefined);
    return ok();
  });
  assert.deepEqual(finished,[]);
});
