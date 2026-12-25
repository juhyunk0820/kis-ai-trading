"""Offline UI regression for weighted strategies and US buying power."""
from pathlib import Path
import re
from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1] / 'web'
PAGE = (WEB / 'index.html').read_text(encoding='utf8')
PAGE = re.sub(r'<script\b.*?</script>|<link\b[^>]*>', '', PAGE, flags=re.S)
APP = (WEB / 'app.js').read_text(encoding='utf8')
HELPERS = APP.split('const input =')[0]
STUB = """
const snapshot={mode:"fixture"}, sent=[], records={};
const epoch=1, checks=[], messages=[];
function feedback(msg){messages.push(msg)} function queueRefresh(){}
async function request(path,body){
  if(path==='/api/strategy/US/power'){checks.push(body);return {started:checks.length===1}}
  const [, , , market,action]=path.split("/");
  const record=records[market]??={version:1,market,settings:{
    ranking:"abs_change",limit:40,preferHeld:true,maxAgeDays:8,minChangePct:null,
    maxChangePct:null,minVolume:null,prompt:market+" 지시",considerations:"",ruleMatch:"all",rules:[],
  }};
  if(!body)return record;
  sent.push({market,action,body});
  if(!action)return records[market]={...record,settings:body.settings,version:record.version+1};
  if(action!=="preview")throw Error("unexpected request");
  const factors={liquidity:95,size:null,financial:55,trend:70,stability:90,news:70};
  return {market,fixture:true,day:'2026-12-28',eligibleForModel:true,input:{
    buyingPower:{verified:1,total:1,budgetUsd:730},selection:{eligible:143,coverage:{...factors,size:0}},
    inputs:[{company:"테스트",symbol:"EX",closeDay:"2026-12-24",held:0,volume:50000,changePct:3,
      selection:{score:79.8,factors},estimatedCashShares:0,brokerBuyableShares:3,
      afterExchangeShares:4,buyingPowerCheckedAt:'2026-12-28T11:00:00Z'}],
  }};
}
"""


def check(browser, width):
    page = browser.new_page(viewport={'width': width, 'height': 900})
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: errors.append(r.url))
    page.route("**/*", lambda route: route.abort())
    page.set_content(PAGE)
    page.add_style_tag(path=WEB / 'style.css')
    page.add_script_tag(content=HELPERS + STUB)
    page.add_script_tag(path=WEB / 'strategy.js')
    page.evaluate("""() => {
      byId("login").hidden=true; byId("desk").hidden=false; byId("strategy").hidden=false;
      byId("heading").textContent="전략 설정"; strategyEditor.open("KR");
    }""")
    rank = page.locator('select[name=ranking]')
    rank.wait_for()
    assert page.locator('#strategyScoring').is_hidden()
    rank.select_option('weighted')
    assert '국내 시가총액' in page.locator('#strategyWeights').inner_text()
    assert page.locator('#strategyWeights output').all_text_contents() == ['30%', '15%', '15%', '15%', '15%', '10%']
    for field in page.locator('#strategyWeights input').all():
        field.fill('0')
    assert not page.evaluate('byId("strategyForm").checkValidity()')
    liquidity = page.locator('[name=weight_liquidity]')
    liquidity.fill('48')
    assert page.locator('#strategyWeights output').first.text_content() == '100%'
    page.locator('[name=lookback]').fill('25')
    page.locator('[name=newsDays]').fill('31')
    assert not page.evaluate('byId("strategyForm").checkValidity()')
    page.locator('[name=newsDays]').fill('14')
    page.locator('[data-strategy-market=US]').click()
    rank.select_option('weighted')
    assert liquidity.input_value() == '30'
    assert '미국 연간' in page.locator('#strategyWeights').inner_text()
    page.locator('[name=weight_news]').fill('40')
    page.locator('#strategyScoreDefaults').click()
    assert page.locator('[name=weight_news]').input_value() == '10'
    page.locator('[data-strategy-market=KR]').click()
    assert liquidity.input_value() == '48'
    page.locator('#strategyForm button[value=preview]').click()
    page.locator('.strategy-score summary').click()
    assert '143종목' in page.locator('#strategyPreview').inner_text()
    assert '자료 없음' in page.locator('.strategy-score').inner_text()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.locator('#strategyForm button[value=save]').click()
    assert page.evaluate('sent.length') == 2
    assert page.evaluate('JSON.stringify(sent[0].body.settings)===JSON.stringify(sent[1].body.settings)')
    saved = page.evaluate('records.KR.settings')
    assert saved['scoring']['lookback'] == 25 and saved['scoring']['newsDays'] == 14
    assert saved['scoring']['weights']['liquidity'] == 48 and saved['preferHeld']
    assert saved['prompt'] == 'KR 지시' and page.evaluate('records.US.version') == 1
    assert page.locator('#strategyForm button[value=save]').is_disabled()
    rank.select_option('volume')
    assert page.locator('#strategyScoring').is_hidden()
    page.locator('#strategyForm button[value=save]').click()
    assert page.evaluate('records.KR.settings.scoring') == saved['scoring']
    assert page.evaluate('records.KR.settings.ranking') == 'volume'
    page.locator('[data-strategy-market=US]').click()
    page.locator('#strategyForm button[value=preview]').click()
    assert 'KIS 매수 가능' in page.locator('#strategyPreview th').last.inner_text()
    assert '매수 공통 예산 730 USD' in page.locator('#strategyPreview').inner_text()
    cell = page.locator('#strategyPreview td').last.inner_text()
    assert '3주' in cell and '환전 후 참고 4주' in cell and '달러만 0주' in cell
    check_power(page)
    assert not errors, errors
    page.close()


def check_power(page):
    page.add_style_tag(path=WEB / 'automation.css')
    page.add_script_tag(path=WEB / 'automation.js')
    # The home page's real event handler, account guard and redraw logic.
    page.add_script_tag(content=APP[APP.index('document.addEventListener("click",'):APP.index('byId("auth").onsubmit')])
    page.add_script_tag(content=APP[APP.index('function recentOrders(s, n)'):APP.index('function portfolio(s)')] +
                        APP[APP.index('function drawData()'):APP.index('function drawActions()')] + """
const tapeView={draw(){}},ownSection=new Set(),page='home';
function portfolio(){} function journal(){} function account(){} function reports(){}
function homeValueCard(){return ''} function allocationContent(){return ''}
const time='2026-12-28T11:00:00Z';
const power={
  status:'partial',day:'2026-12-28',checkedAt:time,total:40,checked:40,verified:35,buyable:32,
  reviewed:false,blocked:1,selectedBuys:3,selectedSells:1,cashKrw:10000000,cashUsd:0,exchangeRate:1450,budgetUsd:6300,
  reason:'일부 후보는 확인하지 못했습니다.',items:Array.from({length:40},(_,i)=>({
    symbol:'TEST'+i,quantity:i===0?0:i===1?null:5,afterExchangeQuantity:8,
    price:200,checkedAt:time
  })),
};
Object.assign(snapshot,{ready:true,orders:[],reports:[],candidates:[],automation:{
  permission:'모의계좌',heartbeat:'테스트',usBuyingPower:power,
  markets:['KR','US'].map(market=>({market,day:power.day,phase:'장전',details:[],
    candidates:4,accepted:0,buyShares:0,sellShares:0,decision:'합성 판단',schedule:'장전 검토'}))
}});
byId('strategy').hidden=true;byId('data').hidden=false;
""")
    for mode, owner in [('live', True), ('fixture', True), ('paper', False), ('paper', True)]:
        page.evaluate('([mode,canManageStrategy])=>{Object.assign(snapshot,{mode,canManageStrategy});drawData()}', [mode, owner])
        assert page.locator('.us-power').count() == int(mode == 'paper' and owner)
    assert '0 USD' in page.locator('.us-power dl').inner_text()
    assert '35 / 40종목' in page.locator('.power-result').inner_text()
    assert '장전 GPT 판단 대기' in page.locator('.power-result').inner_text()
    page.locator('#checkUsPower').click()
    assert page.evaluate('checks') == [{}]
    page.locator('#usPowerDetails summary').click()
    rows = page.locator('#usPowerDetails tbody tr')
    assert '0주' in rows.first.inner_text() and '미확인' in rows.nth(1).inner_text()
    page.locator('#usPowerDetails .tablewrap').evaluate('(el)=>{el.scrollTop=100}')
    page.evaluate('power.status="checking";drawData()')
    assert page.locator('#checkUsPower').is_disabled()
    assert page.locator('#usPowerDetails .tablewrap').evaluate('(el)=>el.scrollTop') == 100
    page.evaluate('power.status="stale";power.budgetUsd=null;power.reviewed=true;drawData()')
    assert '이전 조회' in page.locator('.us-power').inner_text()
    assert '미확인' in page.locator('.us-power dl').inner_text()
    assert '구매력으로 보류 1건' in page.locator('.power-result').inner_text()
    page.locator('#checkUsPower').click()
    assert '1분 후' in page.evaluate('messages.at(-1)')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        for width in (1440, 1024, 390):
            check(browser, width)
            print(f'{width}px passed')
        browser.close()
