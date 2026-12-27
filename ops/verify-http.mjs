import assert from 'node:assert/strict';

const [base = 'http://127.0.0.1:18765', stage = 'development'] = process.argv.slice(2);
const url = new URL(base);
assert.equal(url.hostname, '127.0.0.1', 'Only call an isolated loopback stack');
assert.ok(['development','production'].includes(stage));
const endpoint = (path, options) => fetch(new URL(path, url), {signal: AbortSignal.timeout(8000), ...options});
const post = (path, payload) => endpoint(path, {
  method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload)
});
const health = await endpoint('/health');
assert.equal(health.status, 200);
assert.equal((await health.json()).mode, 'fixture');
assert.equal((await endpoint('/api/snapshot')).status, 401);
assert.equal((await endpoint('/api/report-settings')).status, 401);
assert.equal((await endpoint('/api/lab/reports')).status, 401);
const privateReviews=['graph','preview','shadow','oversight'].map(name=>'/api/ai/quality/'+name);
for(const path of privateReviews)assert.equal((await endpoint(path)).status,401,path);
for (const path of ['/api/archive/reports','/api/archive/questions','/api/market/KR/005930','/api/market/US/AAPL/sources'])
  assert.equal((await endpoint(path)).status, 401, path);
assert.equal((await post('/api/session',{password:'not-an-owner-password'})).status, 401);
const info = await (await endpoint('/api/session-info')).json();
assert.equal(info.demo, stage === 'development');
const session = await post('/api/demo-session',{});
if (stage === 'production') {
  assert.equal(session.status, 403);
} else {
  assert.equal(session.status, 200);
  const {token} = await session.json();
  assert.ok(typeof token === 'string' && token.length > 20);
  const headers = {authorization: 'Bearer ' + token};
  for(const path of privateReviews)assert.equal((await endpoint(path,{headers})).status,403,path);
  const snapshot = await endpoint('/api/snapshot',{headers});
  assert.equal(snapshot.status, 200);
  const account = await snapshot.json();
  assert.equal(account.mode,'fixture');
  assert.match(account.release.version,/^\d+\.\d+\.\d+$/);
  assert.equal(account.release.notices[0].version,account.release.version);
  assert.ok(account.release.notices[0].changes.length > 0);
  assert.ok(Number.isFinite(account.navKrw) && account.navKrw > 0);
  assert.ok(account.holdings.length && account.history.length);
  assert.equal(account.assetAllocation.scope,'combined');
  const [allocation]=account.assetAllocation.groups;
  assert.equal(allocation.currency,'KRW');
  assert.equal(allocation.items.filter(item=>item.kind==='stock').length,account.holdings.length);
  assert.equal(allocation.items.find(item=>item.symbol==='005930').quantity,200);
  assert.equal(allocation.items.find(item=>item.kind==='cash').weightPct,20);
  assert.ok(Math.abs(allocation.items.reduce((sum,item)=>sum+item.weightPct,0)-100)<1e-8);
  assert.equal(account.dailySchedule.length, 3);
  assert.equal(typeof account.scheduledReportsEnabled,'boolean');
  assert.equal((await endpoint('/api/report-settings',{headers})).status,403);
  assert.equal((await endpoint('/api/report-settings',{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'})).status,403);
  assert.deepEqual(account.automation.markets.map(m => m.market), ['KR','US']);
  const kr = account.automation.markets[0].progress;
  assert.deepEqual(kr.steps.map(s=>s.key),['selection','model','power','order','fill']);
  assert.equal(kr.steps[4].status,'부분 체결');
  assert.match(kr.steps[4].detail,/매수 6주.*미체결 4주/);
  assert.doesNotMatch(JSON.stringify(kr),/SIM-017/);
  assert.equal((await endpoint('/api/archive/questions',{headers})).status, 403);
  const archive = await (await endpoint('/api/archive/reports',{headers})).json();
  assert.ok(archive.categories.length && Array.isArray(archive.items));
  for (const [market, symbol] of [['KR','005930'], ['US','AAPL']]) {
    const path = '/api/market/' + market;
    const search = await (await endpoint(path + '?q=' + symbol,{headers})).json();
    assert.ok(search.items.some(stock => stock.symbol === symbol && stock.market === market));
    const instrument = path + '/' + symbol;
    const detail = await (await endpoint(instrument,{headers})).json();
    assert.equal(detail.symbol,symbol);
    assert.ok(detail.history.length >= 2);
    const book = await (await endpoint(instrument + '/book',{headers})).json();
    assert.ok(book.notice && !book.asks.length && !book.bids.length);
    const sources = await (await endpoint(instrument + '/sources',{headers})).json();
    assert.ok(sources.links.length && Array.isArray(sources.news));
  }
  assert.equal((await endpoint('/api/lab/reports',{headers})).status, 401);
  assert.equal((await endpoint('/api/logout',{method:'POST',headers})).status,200);
  assert.equal((await endpoint('/api/snapshot',{headers})).status,401);
}
console.log(stage+' fixture HTTP, authorization and mode isolation checks passed.');
