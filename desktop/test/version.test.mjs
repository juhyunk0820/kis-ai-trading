import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { windowsOffer } from "../src/release-info.ts";

const header = "desktop/windows/TradingDesk/release-version.h";
const notices = "web/releases.json";
const files = [header, notices, "package.json", "desktop/package.json", "package-lock.json", "desktop/package-lock.json",
  "README.md","CHANGELOG.md"];

function fixture(t) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "kis-version-"));
  t.after(() => temp.remove());
  const file = name => join(temp.path, name);
  for (const name of ["ops/version.mjs", ...files]) {
    mkdirSync(dirname(file(name)), { recursive: true });
    copyFileSync(new URL("../../" + name, import.meta.url), file(name));
  }
  const text = name => readFileSync(file(name), "utf8");
  const run = (...args) => {
    const result = spawnSync(process.execPath, ["ops/version.mjs", ...args], { cwd: temp.path, encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  };
  return { text, run, json: name => JSON.parse(text(name)), write: (name, content) => writeFileSync(file(name), content) };
}

test("release preparation bumps all versions and prepends one KST notice without modifying dependencies", t => {
  const { run, text, json } = fixture(t);
  const [major, minor, patch] = json(notices).version.split(".").map(Number);
  const checked = () => {
    const result = run("--check");
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const kst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  assert.equal(checked(), json(notices).version);
  for (const [kind, version] of [
    ["patch", [major, minor, patch + 1].join(".")],
    ["minor", [major, minor + 1, 0].join(".")],
    ["major", [major + 1, 0, 0].join(".")],
  ]) {
    const previous = json(notices).notices;
    const dependencies = json("desktop/package-lock.json").packages;
    const date = kst();
    const result = run(kind, "새 공지", "변경 1", "변경 2");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(checked(), version);
    const [latest, ...rest] = json(notices).notices;
    assert.ok([date, kst()].includes(latest.date));
    const tag = {major:"MAJOR",minor:"FEAT",patch:"FIX"}[kind];
    assert.deepEqual(latest, { version, date: latest.date, title: "새 공지", summary:"변경 1",
      tags:[tag],changeTags:[tag,tag],changes: ["변경 1", "변경 2"] });
    assert.deepEqual(rest, previous);
    assert.ok(text(header).includes(`TRADINGDESK_VERSION ${version.replaceAll(".", ",")},0`));
    for (const prefix of ["", "desktop/"]) {
      assert.equal(json(prefix + "package.json").version, version);
      const lock = json(prefix + "package-lock.json");
      assert.equal(lock.version, version);
      assert.equal(lock.packages[""].version, version);
    }
    dependencies[""].version = version;
    assert.deepEqual(json("desktop/package-lock.json").packages, dependencies);
  }
});

test("grouped tags use one largest bump, preserve BUG notices and ignore duplicate and internal lines",t=>{
  const {run,json,text}=fixture(t);
  const [major,minor]=json(notices).version.split(".").map(Number);
  const next=[major,minor+1,0].join(".");
  const argv=["auto","판단 이력","종목별 기록을 확인합니다.","[UI] 메뉴 정리","[FEAT] 판단 기록 조회",
    "[BUG] 오프라인 조회는 대기 중입니다.","[UI] 메뉴 정리","[INTERNAL] 내부 작업"];
  const result=run(...argv);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),next);
  const current=json(notices).notices[0];
  assert.deepEqual(current.tags,["FEAT","UI","BUG"]);
  assert.deepEqual(current.changeTags,["UI","FEAT","BUG"]);
  assert.deepEqual(current.changes,["메뉴 정리","판단 기록 조회","오프라인 조회는 대기 중입니다."]);
  const notes=run("--notes").stdout.trim();
  assert.ok(notes.startsWith("## v"+next+" / FEAT · UI · BUG / "+current.date));
  assert.match(notes,/### 판단 이력\s+종목별 기록을 확인합니다\./);
  assert.doesNotMatch(notes,/내부 작업/);
  for(const path of ["CHANGELOG.md","README.md"])assert.ok(text(path).replaceAll("\r\n","\n").includes(notes));
  const original=files.map(text);
  assert.equal(run(...argv).stdout.trim(),next);
  assert.equal(run(next,...argv.slice(1)).stdout.trim(),next);
  assert.equal(run("--sync").status,0);
  assert.deepEqual(files.map(text),original);
  assert.equal(run("auto","개편","연결 방식 변경","[UI] 화면 재배치","[MAJOR] 기존 연결 변경","[FEAT] 연결 확인").stdout.trim(),(major+1)+".0.0");
  assert.deepEqual(json(notices).notices[1],current);
  assert.equal(run("patch","임시 공지","[INTERNAL] 내부 제목 제외","[FIX] 수정한 내용").status,0);
  assert.equal(json(notices).notices[0].summary,"수정한 내용");
  for(const path of [notices,"README.md","CHANGELOG.md"])assert.doesNotMatch(text(path),/내부 제목 제외/);
});

test("invalid tags, conflicting target, malformed text and an empty public release are rejected without writes",t=>{
  const {run,text}=fixture(t);
  const original=files.map(text);
  for(const args of [["auto","제목","요약"],["auto","제목","요약","[INTERNAL] 비공개"],
    ["auto","제목","요약","[NEW] 변경"],["auto","제목","요약","변경"],["patch","제목","[MAJOR] 변경"],
    ["0.0.1","제목","요약","[UI] 변경"],["auto","제목","요약","[UI] 제목\n## 잘못된 항목"],
    ["auto","제목","요약","[UI] <html>"],["auto","제목","요약","[UI] https://example.test"]]){
    assert.equal(run(...args).status,1);
  }
  assert.deepEqual(files.map(text),original);
});

test("sync fixes a stale README region, changelog, derived tags and package metadata without a bump",t=>{
  const {run,text,json,write}=fixture(t);
  const version=json(notices).version;
  const prefix="# 문서 앞부분 사용자 수정\n";
  const readme=text("README.md");
  const log=text("CHANGELOG.md");
  write("README.md",prefix+readme.replace("<!-- release:start -->","<!-- release:start --> 누락"));
  assert.equal(run("--check").status,1);
  write("CHANGELOG.md","동기화 전");
  write(header,"old header");
  write("desktop/package.json",JSON.stringify({...json("desktop/package.json"),version:"0.0.0"}));
  const data=json(notices);
  data.notices[0].tags=["FEAT"];
  write(notices,JSON.stringify(data));
  assert.equal(run("--check").status,1);
  assert.equal(run("--sync").stdout.trim(),version);
  assert.equal(text("README.md").replaceAll("\r\n","\n"),prefix+readme.replaceAll("\r\n","\n"));
  assert.equal(text("CHANGELOG.md").replaceAll("\r\n","\n"),log.replaceAll("\r\n","\n"));
  assert.equal(run("--check").stdout,version+"\n");
  write("README.md","missing markers");
  assert.equal(run("--sync").status,1);
  assert.equal(text("README.md"),"missing markers");
});

test("GitHub release notes remain compatible with the Windows updater's pinned commit",t=>{
  const {run,json}=fixture(t);
  const version=json(notices).version,commit="a".repeat(40);
  const workflow=readFileSync(new URL("../../.github/workflows/desktop.yml",import.meta.url),"utf8");
  assert.ok(workflow.includes('$notes = "$tag main $env:GITHUB_SHA 빌드'));
  assert.ok(workflow.includes('node ops/version.mjs --notes'));
  const file={name:"TradingDesk-Windows-x64.zip",state:"uploaded",size:2048,digest:"sha256:"+"b".repeat(64),
    browser_download_url:"https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip"};
  const body="v"+version+" main "+commit+" 빌드\n\n"+run("--notes").stdout;
  const release={tag_name:"desktop-latest",draft:false,prerelease:false,body,assets:[file]};
  assert.deepEqual(windowsOffer(release,"0.0.0"),{version,commit});
  assert.equal(windowsOffer(release,version),null);
});

const block = text => ({body:"검토 메모 제외\r\n<!-- kis-notice:start -->\r\n"+text+"\r\n<!-- kis-notice:end -->\r\n검증 제외"});

test("PR body batch publishes only explicit changes once, supports pinned retries and preserves earlier notices",t=>{
  const {run,write,json,text}=fixture(t);
  const previous=json(notices);
  const [major,minor]=previous.version.split(".").map(Number);
  const expected=[major,minor+1,0].join(".");
  const first=block("제목: 주문 조회\n설명: 체결을 확인합니다.\n- [UI] 주문 표시\n- [INTERNAL] 작업 제외");
  const batch=[{body:"- [MAJOR] 미지정 제외"},first,block("INTERNAL"),first,
    block("제목: 비공개 제외\n설명: 내부 제외\n- [INTERNAL] 검토 제외"),
    block("제목: 잔고 조회\n설명: 체결을 확인합니다.\n- [UI] 주문 표시\n- [FEAT] 잔고 조회"),
    block("제목: 잔고 조회\n설명: 잔고를 확인합니다.\n- [FIX] 수량 수정")];
  write("prs.json","\uFEFF"+JSON.stringify(batch));
  const result=run("--pr","prs.json",expected);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),expected);
  const [latest,...rest]=json(notices).notices;
  assert.equal(latest.title,"주문 조회 · 잔고 조회");
  assert.equal(latest.summary,"체결을 확인합니다. 잔고를 확인합니다.");
  assert.deepEqual(latest.tags,["FEAT","UI","FIX"]);
  assert.deepEqual(latest.changes,["주문 표시","잔고 조회","수량 수정"]);
  assert.deepEqual(rest,previous.notices);
  const generated=files.map(text);
  assert.doesNotMatch(run("--notes").stdout,/제외/);
  assert.equal(run("--pr","prs.json").stdout.trim(),expected);
  assert.equal(run("--check").stdout.trim(),expected);
  assert.deepEqual(files.map(text),generated);
  write("single.json",JSON.stringify(first));
  assert.equal(run("--pr","single.json").status,0);
  assert.equal(json(notices).notices[0].title,"주문 조회");
});

test("private-only batches, invalid blocks, unexpected fields and unknown tags make no edits",t=>{
  const {run,write,text}=fixture(t);
  const original=files.map(text);
  const good=block("제목: 제목\n설명: 설명\n- [UI] 표시");
  for(const input of [[],block("INTERNAL"),{body:"표시 없음"},[good,block("제목: 제목\n설명: 설명\n- [NEW] 변경")],
    {...good,author:"검토용"},[good,block("제목: 제목\n- [FIX] 누락")],{body:good.body+good.body},
    {body:good.body.replace("<!-- kis-notice:end -->","")}]){
    write("prs.json",JSON.stringify(input));
    assert.equal(run("--pr","prs.json").status,1);
  }
  assert.deepEqual(files.map(text),original);
});

test("release checks reject drift, invalid input and unordered histories before writing any files", t => {
  const { run, text, json, write } = fixture(t);
  const originals = files.map(text);
  for (const args of [[], ["wrong", "Title", "Change"], ["minor", "Title"], ["major", "Title", " "]]) {
    assert.equal(run(...args).status, 1);
  }
  assert.deepEqual(files.map(text), originals);
  const data = json(notices);
  const first = data.notices[0];
  const extra = version => JSON.stringify({ ...data, notices: [first, { ...first, version }] });
  const lock = json("package-lock.json");
  lock.packages[""].version = "0.0.0";
  for (const [name, broken] of [
    [header, text(header).replace("TRADINGDESK_VERSION ", "OLD_VERSION ")],
    ["package-lock.json", JSON.stringify(lock)],
    ["desktop/package.json", JSON.stringify({ ...json("desktop/package.json"), version: "0.0.0" })],
    [notices, JSON.stringify({ ...data, notices: [] })],
    [notices, extra("0.01.0")], [notices, extra(first.version)], [notices, extra("65535.1.0")],
  ]) {
    const original = text(name);
    write(name, broken);
    assert.equal(run("--check").status, 1);
    assert.equal(run("patch", "Title", "Change").status, 1);
    assert.equal(text(name), broken);
    write(name, original);
    assert.deepEqual(files.map(text), originals);
  }
});
