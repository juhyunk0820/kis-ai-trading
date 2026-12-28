import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {qualityTabs} from '../desktop/src/quality-text.ts';
import {integratedTabs} from '../web/desk-core.js';

const source = (file:string) => readFileSync(new URL('../'+file, import.meta.url), 'utf8');

test('AI 운영 버전 화면은 기록이 없어도 비교로 연결하고, 열기만 해서는 시험을 실행하지 않는다', async () => {
  const calls:string[] = [], opened:string[] = [];
  let click:(event:unknown)=>void;
  const root = {
    innerHTML:'',
    querySelectorAll:()=>[],
    querySelector:()=>null,
    addEventListener(name:string, handler:typeof click) { if (name==='click') click=handler; },
  };
  const pick = (opsTab:string) => click({target:{closest:()=>({dataset:{opsTab}})}});
  runInNewContext(source('web/quality.js')+'\n'+source('web/aiops.js')+
    '\nqualityView.mount = (_, tab) => opened.push(tab);', {
    opened, document:{getElementById:()=>root}, note:(text:string)=>text,
    request:async (path:string)=>{calls.push(path);return [];},
  });
  pick('versions');
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.match(root.innerHTML,/아직 기록된 프롬프트/);
  const shortcut = /data-ops-tab="([^"]+)">업무별 모델 비교/.exec(root.innerHTML);
  assert.ok(shortcut);
  pick(shortcut[1]);
  assert.deepEqual(opened,['compare']);
  assert.deepEqual(calls,['/api/ai/prompts']);
});

test('웹과 Windows의 AI 운영 안내가 현재 메뉴와 비교 가능한 업무를 가리킨다', () => {
  const group = integratedTabs(true,'paper').find(([,ids])=>ids.includes('aiops'));
  assert.ok(group);
  assert.ok(source('web/app.js').includes(group[0]+' › AI 운영 › 트레이스'));
  const windows = source('desktop/src/AiOps.tsx');
  assert.ok(qualityTabs.some(([key])=>key==='compare'));
  assert.match(windows,/setTab\("compare"\)[^<]*>업무별 모델 비교/);
  for (const dock of [source('web/dock.js'), source('desktop/src/AxDock.tsx')]) {
    assert.match(dock,/r\.assignedTask.*AX 조회.*포트폴리오 평가서/);
    assert.match(dock,/저장하거나 기본으로 되돌리면.*모델 지정이 해제/);
  }
  assert.match(source('web/dock.js'),/외부 AI.*지식 검색.*API 비용/);
  for (const ui of [windows,source('web/aiops.js')]) {
    assert.doesNotMatch(ui,/승격 카드는 다음 단계/);
    assert.match(ui,/장전 판단.*주문.*전송되지 않/);
    assert.match(ui,/모의계좌.*검증.*AX 조회.*포트폴리오 평가서.*복구/);
    assert.match(ui,/의미 검색.*임베딩.*API 비용/);
    assert.match(ui,/오너 대화 전용 도구.*주문·설정 변경.*허용하지 않/);
    assert.match(ui,/외부 AI.*지식 검색.*API 비용/);
  }
});
