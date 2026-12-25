"""Offline UI regression for weighted strategies. No server or real account."""
from pathlib import Path
import re
from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1] / 'web'
PAGE = (WEB / 'index.html').read_text(encoding='utf8')
PAGE = re.sub(r'<script\b.*?</script>|<link\b[^>]*>', '', PAGE, flags=re.S)
HELPERS = (WEB / 'app.js').read_text(encoding='utf8').split('const input =')[0]
STUB = """
const snapshot={mode:"fixture"}, sent=[], records={};
async function request(path,body){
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
    selection:{eligible:143,coverage:{...factors,size:0}},
    inputs:[{company:"테스트",symbol:"EX",closeDay:"2026-12-24",held:0,volume:50000,changePct:3,
      selection:{score:79.8,factors}}],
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
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        for width in (1440, 1024, 390):
            check(browser, width)
            print(f'{width}px passed')
        browser.close()
