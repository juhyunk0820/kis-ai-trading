import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDisclosure, fetchDisclosures, parseDartList, DartError } from '../src/dart.ts';
import { directionalReturn, summarizeFeedback, type DecisionOutcome } from '../src/feedback.ts';

test('DART 공시명 위험 분류와 해제·철회 제외', () => {
  const c = (name: string) => classifyDisclosure(name)?.category ?? null;
  assert.equal(c('횡령ㆍ배임혐의발생'), 'embezzlement');
  assert.equal(c('[기재정정]주요사항보고서(전환사채권발행결정)'), 'dilution');
  assert.equal(c('주요사항보고서(유상증자결정)'), 'dilution');
  assert.equal(c('주요사항보고서(감자결정)'), 'capital_reduction');
  assert.equal(c('조회공시요구(현저한시황변동)'), 'inquiry');
  assert.equal(c('주권매매거래정지(상장적격성 실질심사 대상)'), 'delisting');
  assert.equal(c('투자경고종목지정'), 'market_warning');
  assert.equal(c('회생절차개시신청'), 'insolvency');
  assert.equal(c('투자경고종목지정해제'), null);
  assert.equal(c('주요사항보고서(유상증자결정) 철회'), null);
  assert.equal(c('분기보고서 (2026.09)'), null);
  assert.equal(classifyDisclosure('감자결정')?.severity, 'caution');
  assert.equal(classifyDisclosure('횡령ㆍ배임혐의발생')?.severity, 'block');
});

test('DART 목록 응답은 코스피·코스닥 종목만 남기고 상태 오류를 구분', () => {
  const row = { corp_cls: 'Y', stock_code: '005930', corp_name: '삼성전자', report_nm: '감자결정', rcept_no: '20261203000123',
    flr_nm: '삼성전자', rcept_dt: '20261203', rm: '유' };
  const { rows, totalPages } = parseDartList({ status: '000', total_page: 2,
    list: [row, { ...row, corp_cls: 'E', stock_code: '' }, { ...row, corp_cls: 'N' }, { ...row, rcept_no: 'bad' }] });
  assert.equal(totalPages, 2);
  assert.deepEqual(rows, [{ receiptNo: '20261203000123', symbol: '005930', exchange: 'KOSPI', corpName: '삼성전자',
    reportName: '감자결정', filer: '삼성전자', receivedDate: '2026-12-03', remark: '유' }]);
  assert.deepEqual(parseDartList({ status: '013' }), { rows: [], totalPages: 0 });
  assert.throws(() => parseDartList({ status: '020' }), (e) => e instanceof DartError && e.status === '020');
});

test('DART 목록은 시장별로 모든 페이지를 받고 키는 요청 주소에만 쓴다', async () => {
  const seen: string[] = [];
  const rows = await fetchDisclosures('k'.repeat(40), '20261203', (async (input: URL) => {
    assert.equal(input.origin + input.pathname, 'https://opendart.fss.or.kr/api/list.json');
    const page = Number(input.searchParams.get('page_no')), cls = input.searchParams.get('corp_cls')!;
    seen.push(cls + page);
    return Response.json({ status: '000', total_page: cls === 'Y' ? 2 : 1, list: [{ corp_cls: cls, stock_code: '00000' + page,
      corp_name: 'x', report_nm: 'x', rcept_no: '2026120300000' + page, flr_nm: 'x', rcept_dt: '20261203', rm: '' }] });
  }) as unknown as typeof fetch);
  assert.deepEqual(seen, ['Y1', 'Y2', 'K1']);
  assert.deepEqual(rows.map(r => r.exchange), ['KOSPI', 'KOSPI', 'KOSDAQ']);
  await assert.rejects(fetchDisclosures('k', '2026-12-03'), /형식/);
});

test('지난 판단 성과는 판단 방향과 체결가 기준으로 요약', () => {
  const base: DecisionOutcome = { tradingDate: '2026-11-20', symbol: 'A', company: 'A', side: 'buy', strategyVersion: 2,
    quantity: 10, filled: 4, limitPrice: 100, fillPrice: 98, closes: [99, 100, 101, 102, 107.8] };
  assert.equal(directionalReturn(base, 1), 1.02);
  assert.equal(directionalReturn(base, 5), 10);
  assert.equal(directionalReturn(base, 20), null);
  const sell: DecisionOutcome = { ...base, symbol: 'B', side: 'sell', filled: 0, fillPrice: null, strategyVersion: 1, closes: [95] };
  assert.equal(directionalReturn(sell, 1), 5);
  const s = summarizeFeedback([base, sell], 2)!;
  assert.equal(s.all.count, 2); assert.equal(s.all.fillRate, 50); assert.equal(s.all.hit1dPct, 100);
  assert.equal(s.currentStrategy?.count, 1);
  assert.deepEqual(s.recent.map(r => [r.symbol, r.fill]), [['A', 'partial'], ['B', 'none']]);
  assert.equal(summarizeFeedback([], 1), null);
});
