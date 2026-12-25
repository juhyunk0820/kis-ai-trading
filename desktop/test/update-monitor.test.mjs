import test from "node:test";
import assert from "node:assert/strict";
import { watchUpdate } from "../src/update-monitor.ts";

function setup(t) {
  t.mock.timers.enable({apis:["Date", "setInterval"], now:1000});
  let running = true;
  const events = [];
  const cancel = watchUpdate(() => running, () => events.push("waiting"), () => events.push("exit"));
  return { events, cancel, exit: () => { running = false; }, tick: ms => t.mock.timers.tick(ms) };
}

test("slow update warns once and stays busy past the prior three-minute cutoff", t => {
  const m = setup(t);
  m.tick(179000);
  assert.deepEqual(m.events, []);
  m.tick(1000);
  m.tick(240000);
  assert.deepEqual(m.events, ["waiting"]);
  m.exit();
  m.tick(5000);
  assert.deepEqual(m.events, ["waiting","exit"]);
});

test("early helper exit enables recovery without waiting three minutes", t => {
  const m = setup(t);
  m.exit();
  m.tick(1000);
  assert.deepEqual(m.events, ["exit"]);
  m.tick(200000);
  assert.deepEqual(m.events, ["exit"]);
});

test("leaving the dashboard cancels monitoring without reporting failure", t => {
  const m = setup(t);
  m.cancel();
  m.exit();
  m.tick(300000);
  assert.deepEqual(m.events, []);
});
