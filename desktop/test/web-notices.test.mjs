import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const app = readFileSync(new URL("../../web/app.js", import.meta.url), "utf8");
const markup = runInNewContext(
  app.slice(0, app.indexOf("const input =")) +
    app.slice(app.indexOf("function releaseNotes("), app.indexOf("function details(")) +
    "\nreleaseNotes;",
);

test("web notices sort semantically, open the current release, and treat release copy as text", () => {
  const notices = ["1.2.0", "1.0.0", "1.10.0", "1.10.1"].map(version => ({
    version, date:"2026-12-26", title:"<title>", changes:["<b>변경</b>"],
  }));
  const html = markup({version:"1.10.1", notices});
  assert.match(html, /open.*v1\.10\.1.*현재 버전.*Patch.*v1\.10\.0.*Minor.*v1\.2\.0.*v1\.0\.0.*Major/);
  assert.equal(html.match(/ open>/g)?.length, 1);
  assert.match(html, /&lt;title&gt;.*&lt;b&gt;변경/);
  assert.doesNotMatch(html, /<title>|<b>/);
  assert.equal(notices[0].version,"1.2.0");
  assert.match(markup({notices:[]}),/등록된 업데이트 내역이 없습니다/);
});
