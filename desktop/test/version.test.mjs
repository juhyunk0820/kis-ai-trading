import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const header = "desktop/windows/TradingDesk/release-version.h";
const notices = "web/releases.json";
const files = [header, notices, "package.json", "desktop/package.json", "package-lock.json", "desktop/package-lock.json"];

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
    assert.deepEqual(latest, { version, date: latest.date, title: "새 공지", changes: ["변경 1", "변경 2"] });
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
