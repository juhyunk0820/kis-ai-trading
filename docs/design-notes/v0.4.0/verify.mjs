// Run with Node 26: node --test docs/design-notes/v0.4.0/verify.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Only the bundled sessions.json may be read, even on a configured host.
delete process.env.DATA_DIR
const { marketClock } = await import('../../../src/market-calendar.ts')
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const scripts = [...html.matchAll(/<script id="domain">([\s\S]*?)<\/script>/g)]
assert.equal(scripts.length, 1)
function fixture() {
  return runInNewContext(scripts[0][1] + '\n;({sessions,cutoff,entries,benchmarks,at,summary,simulate})',
    {}, { filename: 'index.html#domain', timeout: 1000 })
}
const { sessions, cutoff, entries, at, summary, simulate } = fixture()
const row = id => entries.find(r => r.id === id)
const near = (value, expected) => assert.ok(Number.isFinite(value) && Math.abs(value - expected) < 1e-9,
  `actual ${value}, expected ${expected}`)

test('합성 달력 전체와 1·5·20일 목표일이 내장 KR·US 거래일과 일치한다', () => {
  for (const market of ['KR', 'US']) {
    const days = []
    for (let t = Date.UTC(2026, 10, 2); t <= Date.UTC(2026, 11, 31); t += 86400000) {
      const session = marketClock(market, new Date(t + 12 * 3600000))
      assert.notEqual(session.phase, 'unknown', session.date)
      if (session.open) days.push(session.date)
    }
    assert.deepEqual([...sessions[market]], days, market)
    for (const r of entries.filter(r => r.market === market)) {
      const start = days.indexOf(r.day)
      assert.ok(start >= 0)
      for (const h of [1, 5, 20]) {
        const x = at(r, h)
        assert.equal(x.target, days[start + h - 1], r.id)
        assert.ok(x.points.every(p => p.day <= cutoff))
      }
    }
  }
  assert.equal(at(row('j'), 5).target, '2026-11-30') // 미국 추수감사절 휴장, 단축장 포함
  assert.equal(at(row('g'), 5).target, '2026-11-27')
  assert.equal(at({ ...row('j'), day: '2026-11-26' }, 1).state, '달력 미확인')
})

test('미선정·종목 보류·시장 보류를 분리하고 보류의 관찰치는 매매 평가에서 제외한다', () => {
  const skipped = at(row('d'), 5)
  assert.equal(skipped.state, '집계 제외')
  assert.equal(skipped.points.length, 0)
  const symbol = at(row('c'), 5)
  const market = at(row('i'), 5)
  assert.equal(symbol.stock, 7)
  assert.equal(market.stock, null)
  assert.equal(market.idx, 1)
  for (const x of [symbol, market]) {
    assert.equal(x.state, '관찰 전용')
    assert.equal(x.relative, null)
    assert.equal(x.mark, null)
    assert.equal(x.realized, null)
  }
  const onlyHolds = summary(entries.filter(r => !r.action), 5)
  assert.equal(onlyHolds.scored, 0)
  assert.equal(onlyHolds.relative, null)
  assert.equal(onlyHolds.mark, null)
})

test('부분 체결은 마지막 누적 수량·금액만 사용하며 차단·미체결에 체결 성과를 붙이지 않는다', () => {
  const buy = at(row('a'), 5)
  assert.equal(buy.filled, 3)
  assert.equal(buy.avg, 101)
  assert.equal(buy.relative, 4)
  near(buy.mark, 100 * (106 / 101 - 1))
  assert.equal(buy.realized, null)
  for (const [id, rel] of [['e', -2], ['h', -1]]) {
    const x = at(row(id), 5)
    assert.equal(x.relative, rel)
    assert.equal(x.avg, null)
    assert.equal(x.mark, null)
    assert.equal(x.realized, null)
  }
})

test('매도 후 하락 회피 성과와 원가 기준 실현손익은 부호가 달라도 유지된다', () => {
  const sale = at(row('b'), 5)
  assert.equal(sale.relative, 7)
  near(sale.mark, 100 * (1 - 190 / 202))
  assert.equal(sale.realized, -26)
  assert.equal(at(row('b'), 20).realized, -26)
  assert.equal(at({ ...row('b'), basis: undefined }, 5).realized, null)
  assert.equal(at(row('j'), 5).relative, -2)
  assert.equal(at(row('j'), 5).realized, 19)
})

test('누락 종가를 다음 날로 대체하지 않고 미도래·0%·지수 누락을 구분한다', () => {
  const missing = at(row('g'), 5)
  assert.equal(missing.state, '종가 누락')
  assert.equal(missing.close, null)
  assert.equal(missing.relative, null)
  assert.equal(missing.mark, null)
  assert.equal(at(row('h'), 1).stock, 0)
  const future = at(row('k'), 5)
  assert.equal(future.state, '기간 미도래')
  assert.equal(future.stock, null)
  assert.equal(future.idx, null)
  const isolated = fixture()
  isolated.benchmarks.u1[4] = null
  const noIndex = isolated.at(row('a'), 5)
  assert.equal(noIndex.state, '지수 누락')
  assert.equal(noIndex.relative, null)
  near(noIndex.mark, 100 * (106 / 101 - 1))
})

test('판단·주문·체결·산출 건수 및 기간별 평균은 각 지표의 유효 표본만 사용한다', () => {
  const s = summary(entries, 5)
  assert.deepEqual([s.refs, s.picks, s.sent, s.filled, s.market, s.explicit, s.unselected], [9, 7, 6, 5, 3, 1, 1])
  assert.deepEqual([s.scored, s.missing, s.waiting], [5, 1, 2])
  near(s.relative, (4 + 7 - 2 - 1 - 2) / 5)
  near(s.mark, 100 * ((106 / 101 - 1) + (1 - 190 / 202) + (1 - 412 / 404)) / 3)
  assert.equal(summary(entries, 1).scored, 7)
  assert.equal(summary(entries, 20).scored, 3)
  assert.equal(summary([], 5).relative, null)
})

test('모든 합성 회차에서 시장 보류는 원제안이 없는 방향에만 있고 종목 수가 맞는다', () => {
  for (const plan of new Set(entries.map(r => r.plan))) {
    const group = entries.filter(r => r.plan === plan)
    const s = summary(group, 5)
    assert.equal(s.refs, s.picks + s.explicit + s.unselected)
    assert.equal(new Set(group.filter(r => r.symbol).map(r => r.symbol)).size, s.refs)
    for (const side of ['매수', '매도']) {
      const proposals = group.filter(r => r.kind === side)
      const holds = group.filter(r => r.kind === '시장 보류' && r.status === side)
      assert.equal(holds.length, proposals.length ? 0 : 1)
    }
    for (const r of group) {
      if (r.kind.endsWith('보류')) assert.ok(r.reason && ['매수', '매도'].includes(r.status))
      if (!r.action) assert.equal(r.states.length, 0)
      let last = 0
      for (const [, filled, amount] of r.states) {
        assert.ok(filled >= last && filled <= r.qty)
        assert.equal(filled > 0, amount > 0)
        last = filled
      }
    }
  }
})

test('단일 HTML에 모든 화면이 포함되고 외부 요청·폼·저장소 사용이 없다', () => {
  assert.match(html, /default-src 'none'/)
  assert.doesNotMatch(html, /<(?:form|iframe|object|embed|link)\b|\b(?:href|src|action)\s*=\s*["'](?:https?:|\/\/)/i)
  assert.doesNotMatch(html, /\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|EventSource)\b/)
  assert.match(html, /합성 데이터/)
})

test('모의 재실행·중복 판단·발행 중단·종가 정정 시 발행본과 행 수가 일관된다', () => {
  const initial = simulate({}, 0)
  assert.deepEqual([initial.revision, initial.count, initial.fail], [1, 33, null])
  const corrected = simulate(initial, 3)
  assert.deepEqual([corrected.revision, corrected.count, corrected.fail], [2, 33, null])
  for (const prev of [initial, corrected]) {
    for (const [mode, failedStage] of [[1, null], [2, 1], [4, 4]]) {
      const next = simulate(prev, mode)
      assert.equal(next.revision, prev.revision)
      assert.equal(next.count, 33)
      assert.equal(next.fail, failedStage)
    }
  }
  assert.equal(at(row('a'), 5, initial.revision).close, 106)
  assert.equal(at(row('a'), 5, corrected.revision).close, 107)
  near(summary(entries, 5, corrected.revision).relative, 1.4)
  for (const h of [1, 20]) {
    assert.equal(summary(entries, h, initial.revision).relative, summary(entries, h, corrected.revision).relative)
  }
})
