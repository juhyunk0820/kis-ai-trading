import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compareVersions, releaseHistory, releaseKind, windowsOffer } from "../src/release-info.ts";

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("only offer newer complete stable Windows packages from the pinned project", () => {
  const commit = "b".repeat(40);
  const file = {name:"TradingDesk-Windows-x64.zip", digest:"sha256:" + "c".repeat(64), state:"uploaded", size:10000,
    browser_download_url:"https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip"};
  const latest = {tag_name:"desktop-latest", body:"v0.10.0 main " + commit + " 빌드", draft:false, prerelease:false, assets:[file]};
  assert.deepEqual(windowsOffer(latest,"0.9.9"), {version:"0.10.0",commit});
  for (const installed of ["0.10.0","1.0.0"]) assert.equal(windowsOffer(latest,installed),null);
  for (const changed of [{prerelease:true},{draft:true},{tag_name:"other"},{body:"v0.10.0 main invalid "},
    {assets:[file,file]},{assets:[]},{assets:[{...file,digest:""}]},{assets:[{...file,state:"pending"}]},
    {assets:[{...file,browser_download_url:"https://example.com/other.zip"}]},{assets:[{...file,size:0}]}])
    assert.throws(() => windowsOffer({...latest,...changed},"0.2.0"));
});
const notice = version => ({ version, date: "2026-12-26", title: "변경 내역", changes: ["설명"] });

test("desktop compares strict major.minor.patch as numbers and rejects malformed offers", () => {
  assert.equal(compareVersions("0.10.0", "0.9.99"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("0.2.10", "0.2.11"), -1);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
  for (const version of ["0.1", "0.01.2", "v1.0.1", "0.1.2-beta", "0.2.0 ", "0.0.-1", "1.2.3\n",
    "9007199254740992.0.0", "1.2.3.4", null, undefined]) {
    assert.throws(() => compareVersions(version, "0.1.0"));
    assert.throws(() => compareVersions("0.1.0", version));
  }
  assert.match(releaseKind("1.0.0"), /Major/);
  assert.match(releaseKind("0.2.0"), /Minor/);
  assert.match(releaseKind("1.2.3"), /Patch/);
});

test("the sidebar version is bundled with the installed Windows app", () => {
  const app = json("../../web/releases.json");
  assert.equal(app.version, json("../package.json").version);
  assert.equal(app.version, json("../../package.json").version);
  assert.equal(releaseHistory(app).notices[0].version, app.version);
  assert.equal(releaseHistory(app).serverVersion, null);
});

test("server announcements supplement but cannot replace the installed app's own notices", () => {
  const local = { version:"0.9.0", notices:[notice("0.9.0"),notice("0.1.0")] };
  const server = { version:"0.10.1", notices:[
    notice("0.10.0"), { ...notice("0.9.0"), title:"다른 설명" }, notice("0.10.1"),
    notice("9.0.0"), notice("invalid"), { ...notice("0.4.0"), changes:[{}] }, null,
  ]};
  const result = releaseHistory(local, server);
  assert.equal(result.serverVersion,"0.10.1");
  assert.deepEqual(result.notices.map(n=>n.version),["0.10.1","0.10.0","0.9.0","0.1.0"]);
  assert.deepEqual(result.notices[2],local.notices[0]);
  assert.deepEqual(releaseHistory(local,{version:"0.1.0",notices:[]}).notices,local.notices);
  assert.deepEqual(releaseHistory(local,{version:"oops",notices:server.notices}),releaseHistory(local));
});
