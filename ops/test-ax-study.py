"""Local-only smoke test. Uses Node and Python Playwright with installed Edge."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = json.loads(subprocess.check_output([
    'node', '--input-type=module', '-e',
    "import {questions,expected} from './ops/ax-benchmark-fixtures.mjs';"
    "console.log(JSON.stringify({questions,expected}));",
], cwd=ROOT))
ANSWERS = [[(1, 2), (0, 0), (2, 1)], [(2, 1), (0, 1), (1, 0)], [(1, 2), (2, 1)]]
SAMPLE = '<img src="https://example.invalid/bad" onerror="alert(1)">'
ROWS = [
    dict(id=f'Q{i+1}', question=q, model='synthetic', calls=2, elapsedMs=1000, answer=SAMPLE,
         sourceIds=['T-1'], evidence=[dict(id='T-1', summary=SAMPLE, refs=['order:O-9'])])
    for i, q in enumerate(FIXTURES['questions'])
]


def upload(page, rows):
    page.locator('#file').set_input_files({
        'name': 'sample.json', 'mimeType': 'application/json',
        'buffer': json.dumps(dict(version=1, rows=rows)).encode(),
    })


def check(browser, mobile):
    page = browser.new_page(viewport={'width': 390 if mobile else 1440, 'height': 844})
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda req: errors.append(req.url) if req.url.startswith('http') else None)
    page.set_default_timeout(4000)
    html = ROOT / 'ops/ax-study.html'
    page.goto(html.as_uri())
    if not mobile:
        with TemporaryDirectory() as tmp:
            standalone = Path(tmp) / 'embedded.html'
            content = html.read_text(encoding='utf8')
            tag = '<script id="study-data" type="application/json">'
            embedded = json.dumps(dict(version=1, rows=ROWS)).replace('<', r'\u003c')
            standalone.write_text(content.replace(tag, tag + embedded), encoding='utf8')
            page.goto(standalone.as_uri())
            assert page.locator('#start').is_enabled()
            assert not page.locator('img').count()
    upload(page, ROWS[:2])
    page.get_by_text('응답 파일을 확인하세요.', exact=False).wait_for()
    assert page.locator('#start').is_disabled()
    mode = 'ax' if mobile else 'manual'
    page.select_option('#order', mode)
    rows = [r.copy() for r in ROWS]
    rows[0]['evidence'] = [dict(id='T-1', refs=['order:O-9'],
        summary=json.dumps(dict(steps=[dict(step='주문', ref='order:O-9', summary='체결')])))]
    if mobile:
        rows[1].update(error='failed', answer='')
    upload(page, rows)
    page.locator('#start').click()
    for step in range(6):
        if step:
            page.locator('#next').click()
        q = step % 3
        assert page.locator('h1').text_content() == FIXTURES['questions'][q]
        assert not page.locator('img').count()
        for summary in page.locator('summary').all():
            if not (mobile and step == 2):
                summary.click()
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        if step == 0:
            page.select_option('#a0', '2')
        for i, (a, s) in enumerate(ANSWERS[q]):
            page.select_option(f'#a{i}', str(a))
            page.select_option(f'#s{i}', '-1' if mobile and step == 2 and i == 0 else str(s))
        page.locator('form button').click()
    with page.expect_download() as event:
        page.locator('#download').click()
    with TemporaryDirectory() as tmp:
        dest = Path(tmp) / 'result.json'
        event.value.save_as(str(dest))
        result = json.loads(dest.read_bytes())
    assert len(result['attempts']) == 6
    assert result['attempts'][0]['method'] == mode
    assert result['attempts'][0]['corrections'] == 1
    for i, trial in enumerate(result['attempts']):
        assert [item['requiredRefs'] for item in trial['result']] == FIXTURES['expected'][i % 3]
    manual, ax = result['summary']
    assert manual['modelMs'] == 0 and ax['modelMs'] == 3000
    assert manual['passed'] == 3 and ax['passed'] == (1 if mobile else 3)
    assert ax['missingPct'] == (25 if mobile else 0)
    assert sum(p['eligible'] for p in result['pairs']) == (1 if mobile else 3)
    assert not errors, errors
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', headless=True)
        check(edge, mobile=False)
        check(edge, mobile=True)
        edge.close()
        print('Passed both offline AX review paths with synthetic fixture data.')
