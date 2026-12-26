import test from 'node:test';
import assert from 'node:assert/strict';

test('AX 패널의 화면 문맥: 보이는 종목으로 "이거"를 바꾸고, 형식이 맞지 않는 값은 버린다', async () => {
  process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused';
  const {screenContext, withScreenSymbol} = await import('../src/ax.ts');
  const kr = screenContext({page: 'markets', title: '시장·후보', market: 'KR', symbol: '005930', name: '삼성전자'});
  assert.deepEqual(kr, {page: 'markets', title: '시장·후보', market: 'KR', symbol: '005930', name: '삼성전자'});
  assert.equal(withScreenSymbol('이거 10주 사줘', kr), '삼성전자 10주 사줘');
  assert.equal(withScreenSymbol('이 종목 5주 매도해줘', kr), '삼성전자 5주 매도해줘');
  assert.equal(withScreenSymbol('이것저것 알려줘', kr), '이것저것 알려줘');
  assert.equal(withScreenSymbol('삼성전자 1주 사줘', kr), '삼성전자 1주 사줘');
  const us = screenContext({page: 'markets', market: 'US', symbol: 'NVDA', name: '엔비디아'});
  assert.equal(withScreenSymbol('이거 2주 사줘', us), 'NVDA 2주 사줘');
  // No symbol on screen → nothing replaced; bad shapes are dropped.
  assert.equal(withScreenSymbol('이거 2주 사줘', screenContext({page: 'home', title: '운용 데스크'})), '이거 2주 사줘');
  assert.deepEqual(screenContext({page:'evaluations', title:'판단 평가'}), {page:'evaluations', title:'판단 평가'});
  assert.deepEqual(screenContext({page: 'markets', symbol: '005930'}), {page: 'markets', title: undefined});
  assert.equal(screenContext({page: 'Home<script>'}), undefined);
  assert.equal(screenContext('markets'), undefined);
  assert.deepEqual(screenContext({page: 'markets', market: 'KR', symbol: '; drop'}), {page: 'markets', title: undefined});
});

test('평가 도구는 오너 채팅에만 제공하고 보고서, 데모, 위임한 MCP 토큰에서는 숨긴다', async () => {
  process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused';
  const {supervisorTools} = await import('../src/ax-supervisor.ts');
  const {mcpTools} = await import('../src/mcp.ts');
  const evaluation = (t:{name:string}) => t.name==='evaluations_review';
  assert.ok(supervisorTools({owner:true},true).some(evaluation));
  assert.ok(!supervisorTools({owner:true},false).some(evaluation));
  assert.ok(!supervisorTools({owner:false},true).some(evaluation));
  assert.ok(!mcpTools().some(evaluation));
});
