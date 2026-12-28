"""Edge integration test for an isolated development fixture on port 19868.

Start APP_MODE=fixture, DEPLOY_ENV=development with the disposable test owner
password below. This script never reads credentials or writes browser state to disk.
"""
from pathlib import Path
from time import time
import json

from playwright.sync_api import expect, sync_playwright


BASE = 'http://127.0.0.1:19868'
PASSWORD = 'synthetic-session-2026-owner'
DEVICE_KEY = 'kis-desk-device'
RELEASE = json.loads((Path(__file__).resolve().parents[1] / 'web/releases.json').read_text(encoding='utf8'))


def isolated_context(browser, state=None):
    context = browser.new_context(storage_state=state, service_workers='block')
    context.set_default_timeout(10000)
    context.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.abort())
    return context


def storage(page):
    return page.evaluate('() => [{...sessionStorage}, {...localStorage}]')


def check_direct_navigation(page):
    expect(page.locator('#deskScope')).to_be_hidden()
    expect(page.locator('[data-desk="back"]')).to_have_count(0)
    expect(page.locator('button:visible').filter(has_text='이전 화면')).to_have_count(0)


def check_notices(page):
    check_direct_navigation(page)
    expect(page.locator('#deskVersion')).to_have_text('v' + RELEASE['version'])
    page.locator('#notices').click()
    expect(page.locator('#dialogTitle')).to_have_text('공지사항')
    check_direct_navigation(page)
    entries = page.locator('.release-entry')
    expect(entries).to_have_count(len(RELEASE['notices']))
    expect(page.locator('.release-entry[open] .release-current')).to_have_text('현재 버전')
    for i, notice in enumerate(RELEASE['notices']):
        item = entries.nth(i)
        expect(item.locator('.release-heading strong')).to_have_text('v' + notice['version'])
        expect(item.locator('.release-title')).to_have_text(notice['title'])
        if notice['version'] != RELEASE['version']:
            item.locator('summary').click()
        expect(item.locator('li').first).to_be_visible()
        tags = notice.get('changeTags', [])
        if tags:
            expect(item.locator('.release-tag')).to_have_text(['[' + tag + ']' for tag in tags])
            expect(item).to_contain_text(notice['summary'])
        expect(item.locator('li')).to_have_text([
            ('[' + tags[j] + ']' if tags else '') + change for j, change in enumerate(notice['changes'])
        ])
    page.keyboard.press('Escape')
    expect(page.locator('#detail')).to_be_hidden()
    check_direct_navigation(page)


def check_desk(page):
    # Only the isolated fixture server supplies this deterministic order.
    writes = []
    def inspect(request):
        if request.method not in ('GET', 'HEAD'):
            writes.append(request.method)
    page.on('request', inspect)
    target = page.locator
    def select(key):
        target('[data-desk="' + key + '"]').click()
    def check_return_icon(destination):
        button = target('[data-desk="back"]')
        expect(button).to_be_visible()
        expect(button).to_have_attribute('aria-label', destination + ' 돌아가기')
        expect(button).to_have_attribute('title', destination + ' 돌아가기')
        expect(button).to_have_text('')
        expect(button.locator('svg')).to_be_visible()
    try:
        expect(target('#menu button')).to_have_count(8)
        for key in ('markets', 'journal', 'portfolio', 'home'):
            target('#menu [data-page=' + key + ']').click()
            expect(target('#menu [aria-current="page"]')).to_have_attribute('data-page', key)
            check_direct_navigation(page)
        expect(target('#deskOverview')).to_be_visible()
        expect(target('#deskRecent')).to_contain_text('최근 주문')
        expect(target('#deskHoldings')).to_contain_text('보유 자산')
        target('#menu [data-page=portfolio]').click()
        for tab in ('portfolio','compare','profitCalendar','assets','aiPerformance'):
            expect(target('#deskTabs [data-page=' + tab + ']')).to_be_visible()
        target('#deskTabs [data-page=assets]').click()
        expect(target('#data')).to_contain_text('자산 구성')
        target('#menu [data-page=judgments]').click()
        expect(target('#deskTabs [data-page=statements]')).to_have_count(0)
        expect(target('#deskTabs [data-page=evaluations]')).to_be_visible()
        target('#menu [data-page=ax]').click()
        for button in ('axChatTab','axReportsTab','ax-graph','ax-preview'):
            expect(target('#' + button)).to_be_visible()
        target('#menu [data-page=checks]').click()
        expect(target('#deskMain')).to_contain_text('지금 확인할 일')
        check_direct_navigation(page)
        select('session:US')
        expect(target('.ds-date')).to_contain_text('ET')
        select('session:KR')
        expect(target('.ds-date')).to_contain_text('KST')
        expect(target('.ds-steps button')).to_have_count(5)
        page.set_viewport_size({'width':1024, 'height':680})
        select('row:order:O-017')
        expect(target('.ds-detail')).to_contain_text('부분 체결')
        select('market')
        expect(target('#marketStockTitle')).to_have_text('삼성전자')
        for section in ('marketSources','marketFinancial','marketDepth'):
            target('[data-stock-tab='+section+']').click()
            expect(target('#'+section)).to_be_visible()
        expect(target('[data-desk="performance"]')).to_be_visible()
        check_return_icon('운용 데스크')
        select('order')
        expect(target('.ds-ledger')).to_contain_text('6주')
        check_return_icon('시장·후보')
        select('back')
        expect(target('#marketStockTitle')).to_have_text('삼성전자')
        expect(target('#deskScope')).to_contain_text('005930')
        select('order')
        expect(target('.ds-ledger')).to_contain_text('O-017')
        select('assets')
        for key in ('ax', 'preview'):
            select(key)
            expect(target('#graphAnchor')).to_contain_text('order:O-017')
            expect(target('#graphSymbol')).to_have_value('005930')
            expect(target('#graphDay')).to_have_value('2026-12-03')
            expect(target('#graphGPT')).not_to_be_checked()
            expect(target('#graphVector')).not_to_be_checked()
            if key == 'preview':
                expect(target('#graphKind')).to_have_value('trade_review')
            select('back')
            expect(target('.ds-ledger')).to_contain_text('O-017')
        select('back')
        select('back')
        select('back')
        expect(target('.ds-detail')).to_contain_text('6주')
        select('list')
        check_direct_navigation(page)
        select('row:order:O-017')
        select('market')
        check_return_icon('운용 데스크')
        target('#menu [data-page=journal]').click()
        check_direct_navigation(page)
        expect(target('.ds-ledger')).to_have_count(0)
        assert not writes, writes
    finally:
        page.remove_listener('request', inspect)
        page.set_viewport_size({'width':1440, 'height':900})


def check_invalid_restore(browser, saved, bad_cookie=False):
    with isolated_context(browser, saved) as context:
        if bad_cookie:
            context.add_cookies([{**saved['cookies'][0], 'value': 'A' * 43}])
        page = context.new_page()
        with page.expect_response(BASE + '/api/browser-session') as restore:
            page.goto(BASE)
        assert restore.value.status == 401
        expect(page.locator('#feedback')).to_contain_text('다시 로그인')
        expect(page.locator('#auth button')).to_be_enabled()
        expect(page.locator('#desk')).to_be_hidden()
        assert all(DEVICE_KEY not in s for s in storage(page))


def check(browser, remember):
    with isolated_context(browser) as context:
        health = context.request.get(BASE + '/health', max_redirects=0).json()
        info = context.request.get(BASE + '/api/session-info', max_redirects=0).json()
        if health.get('mode') != 'fixture' or not info.get('demo'):
            raise RuntimeError('Only an isolated local development fixture is allowed.')
        page = context.new_page()
        page.goto(BASE)
        expect(page.locator('#remember')).not_to_be_checked()
        if remember:
            page.locator('#remember').check()
        page.locator('#password').fill(PASSWORD)
        with page.expect_response(BASE + '/api/session') as login, page.expect_response(BASE + '/api/snapshot') as snapshot:
            page.locator('#auth button').click()
        assert login.value.ok and snapshot.value.ok
        auth = login.value.json()
        assert abs(auth['expiresAt'] / 1000 - time() - (7 * 86400 if remember else 12 * 3600)) < 60
        data = snapshot.value.json()
        assert data['canManageStrategy'] and data['release'] == RELEASE
        expect(page.locator('#notices')).to_be_visible()
        expect(page.locator('#password')).to_have_value('')

        cookie, = context.cookies()
        assert cookie['httpOnly'] and cookie['sameSite'] == 'Strict' and cookie['path'] == '/api/browser-session'
        assert cookie['value'] not in (auth['token'], auth['device'], PASSWORD)
        if remember:
            assert abs(cookie['expires'] - auth['expiresAt'] / 1000) < 60
        else:
            assert cookie['expires'] == -1
        initial = storage(page)
        assert initial[int(remember)][DEVICE_KEY] == auth['device']
        assert DEVICE_KEY not in initial[int(not remember)]
        assert all(secret not in json.dumps(initial) for secret in (PASSWORD, auth['token'], cookie['value']))

        with page.expect_response(BASE + '/api/browser-session') as restore:
            page.reload()
        assert restore.value.ok and restore.value.json()['expiresAt'] == auth['expiresAt']
        check_notices(page)
        if not remember:
            check_desk(page)
        assert storage(page) == initial
        tab = context.new_page()
        if remember:
            with tab.expect_response(BASE + '/api/browser-session') as resume:
                tab.goto(BASE)
            assert resume.value.ok
            expect(tab.locator('#notices')).to_be_visible()
            saved = context.storage_state()
            check_invalid_restore(browser, saved, bad_cookie=True)
        else:
            tab.goto(BASE)
            expect(tab.locator('#demo')).to_be_visible()
            expect(tab.locator('#auth')).to_be_visible()
            expect(tab.locator('#desk')).to_be_hidden()
        tab.close()

        with page.expect_response(BASE + '/api/logout') as logout:
            page.locator('#logout').click()
        assert logout.value.ok
        expect(page.locator('#auth')).to_be_visible()
        assert not context.cookies() and all(DEVICE_KEY not in s for s in storage(page))
        if not remember:
            # The same tab can reconnect to a snapshot with identical symbols.
            # Removing the tape on logout must also invalidate its markup cache.
            expect(page.locator('#tape')).to_be_empty()
            page.locator('#password').fill(PASSWORD)
            page.locator('#auth button').click()
            expect(page.locator('#tape .tape-track')).to_be_visible()
            page.locator('#menu [data-page=markets]').click()
            page.locator('#marketStrip > summary').click()
            expect(page.locator('#marketIndices .market-quotes')).to_be_visible()
            page.locator('#logout').click()
            expect(page.locator('#auth')).to_be_visible()
        page.reload()
        expect(page.locator('#demo')).to_be_visible()
        expect(page.locator('#auth')).to_be_visible()
        assert context.request.get(BASE + '/api/snapshot', max_redirects=0,
                                   headers={'Authorization': 'Bearer ' + auth['token']}).status == 401
        if remember:
            # A valid cookie and binding saved before logout must no longer restore.
            check_invalid_restore(browser, saved)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        for remember in (False, True):
            check(browser, remember)
            print(f'Edge fixture: remember={remember} passed')
        browser.close()
