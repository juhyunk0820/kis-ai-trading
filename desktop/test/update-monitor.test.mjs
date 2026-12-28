import test from "node:test";
import assert from "node:assert/strict";
import { watchUpdate, updateFailure, manualUpdateUrl, launchOrResume, needsManualUpdate } from "../src/update-monitor.ts";

function setup(t) {
  t.mock.timers.enable({apis:["Date", "setInterval"], now:1000});
  let status = null;
  const events = [];
  const cancel = watchUpdate(() => status, () => events.push("waiting"), code => events.push(code));
  return { events, cancel, exit: code => { status = code; }, tick: ms => t.mock.timers.tick(ms) };
}

test("slow update warns once and stays busy past the prior three-minute cutoff", t => {
  const m = setup(t);
  m.tick(179000);
  assert.deepEqual(m.events, []);
  m.tick(1000);
  m.tick(240000);
  assert.deepEqual(m.events, ["waiting"]);
  m.exit(11);
  m.tick(5000);
  assert.deepEqual(m.events, ["waiting",11]);
});

test("early helper exit enables recovery without waiting three minutes", t => {
  const m = setup(t);
  m.exit(13);
  m.tick(1000);
  assert.deepEqual(m.events, [13]);
  m.tick(200000);
  assert.deepEqual(m.events, [13]);
});

test("leaving the dashboard cancels monitoring without reporting failure", t => {
  const m = setup(t);
  m.cancel();
  m.exit(12);
  m.tick(300000);
  assert.deepEqual(m.events, []);
});

test("reconnecting after login monitors the existing installer and allows a retry once it exits", t => {
  let running = true;
  const calls = [];
  const helper = { isRunning: () => running, launch: (...args) => { calls.push(args); return true; } };
  const prior = setup(t);
  prior.cancel();
  assert.ok(launchOrResume(helper, "1.2.3", "a".repeat(40)));
  assert.equal(calls.length, 0);
  const resumed = [];
  watchUpdate(() => running ? null : 11, () => assert.fail(), code => resumed.push(code));
  running = false;
  t.mock.timers.tick(1000);
  assert.deepEqual(resumed, [11]);
  assert.ok(launchOrResume(helper, "1.2.3", "a".repeat(40)));
  assert.deepEqual(calls, [["1.2.3", "a".repeat(40)]]);
  assert.deepEqual(prior.events, []);
});

test("only installation recovery errors offer the manual ZIP", () => {
  for (const code of [13, 17, 18]) assert.ok(needsManualUpdate(code));
  for (const code of [0, 10, 11, 12, 14, 15, 16, 19, 20, 21]) assert.equal(needsManualUpdate(code), false);
  assert.match(updateFailure(21), /다른 창에서 업데이트/);
});

test("known updater exits identify the failure stage and expose only the official ZIP", () => {
  const expected = [/배포 정보/, /연결/, /무결성/, /다른 파일/, /앱 창/, /쓰기 권한/,
    /기존 버전으로 복원했/, /복원하지 못/, /시작하지 못/, /WebView2/, /버전/];
  expected.forEach((reason, index) => {
    const code = 10 + index;
    const message = updateFailure(code);
    assert.match(message, reason);
    assert.ok(message.includes(String(code)));
  });
  assert.equal(manualUpdateUrl,
    "https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip");
});

test("unknown or zero exits without an app restart cannot imply a successful update or a specific cause", t => {
  const m = setup(t);
  m.exit(0);
  m.tick(2000);
  assert.deepEqual(m.events, [0]);
  for (const code of [-1, 0, 500, undefined, "13", "__proto__"]) {
    const message = updateFailure(code);
    assert.match(message, /확인할 수 없습니다/);
    assert.doesNotMatch(message, /설치 완료|성공|쓰기 권한|다른 파일/);
  }
});
