import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultServerAddress,
  HttpError,
  request,
  serverAddress,
  signIn,
  watch,
} from "../src/connection.ts";

test("the desktop starts on the local production paper account", () => {
  assert.equal(defaultServerAddress, "http://127.0.0.1:18776");
});

test("owner sessions accept HTTPS or HTTP on loopback only", () => {
  assert.equal(
    serverAddress(" HTTP://LOCALHOST:18765/ "),
    "http://localhost:18765",
  );
  assert.equal(serverAddress("https://home.example"), "https://home.example");
  for (const address of [
    "http://localhost.evil.example",
    "http://127.0.0.1@other.example",
    "https://a:pw@home.example",
    "https://home.example/api",
    "https://home.example#foo",
    "http://192.168.1.2",
    "http://[::1]:70000",
  ]) {
    assert.throws(() => serverAddress(address));
  }
});

test("fixture login never forwards a password and owner login forwards it to the session endpoint", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return Response.json({ token: "example-token" });
  });
  const base = "http://localhost:18765";
  assert.deepEqual(await signIn(base, "dummy", true), {
    base,
    token: "example-token",
  });
  await signIn(base, "dummy", false);
  assert.deepEqual(calls, [
    [base + "/api/demo-session", {}],
    [base + "/api/session", { password: "dummy" }],
  ]);
});

test("unauthorized snapshot returns a typed authentication error", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 }),
  );
  await assert.rejects(
    request("https://home.example", "/api/snapshot", "expired"),
    (e) => e instanceof HttpError && e.status === 401 && e.message.includes("세션"),
  );
});

test("sign-in errors identify the affected login method and never try a second address", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return new Response(null, {status: url.endsWith("/api/demo-session") ? 403 : 401});
  });
  await assert.rejects(signIn(defaultServerAddress, "fixture-only", false),
    (e) => e instanceof HttpError && e.status === 401 && e.message.includes("오너 비밀번호"));
  await assert.rejects(signIn(defaultServerAddress, "", true),
    (e) => e instanceof HttpError && e.status === 403 && e.message.includes("개발 샘플 서버"));
  assert.deepEqual(calls,[defaultServerAddress + "/api/session",defaultServerAddress + "/api/demo-session"]);
});

test("strategy tests submit one confirmed request and preserve the server's data or credit explanation", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({url, payload: JSON.parse(init.body), method: init.method});
    return Response.json({error: "모델 API 크레딧을 확인하세요."}, {status: 429});
  });
  const payload = {confirmed: true, settings: {prompt: "테스트 지시문"}};
  await assert.rejects(request("https://home.example", "/api/strategy/KR/test", "owner", payload),
    e => e instanceof HttpError && e.status === 429 && e.message === "모델 API 크레딧을 확인하세요.");
  assert.deepEqual(calls, [{url: "https://home.example/api/strategy/KR/test", payload, method: "POST"}]);
});

test("authenticates websocket in first message and coalesces snapshot reloads", async (t) => {
  let socket;
  const sent = [],
    calls = [],
    updates = [], states = [];
  class Socket {
    constructor(url) {
      this.url = url;
      socket = this;
    }
    send(value) {
      sent.push(JSON.parse(value));
    }
    close() {
      this.onclose?.();
    }
  }
  const oldWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => {
    globalThis.WebSocket = oldWebSocket;
  });
  t.mock.method(
    globalThis,
    "fetch",
    (url, init) =>
      new Promise((resolve) =>
        calls.push({ url, headers: init.headers, resolve }),
      ),
  );
  const stream = watch(
    { base: "https://home.example", token: "only-in-header" },
    (s) => updates.push(s),
    (value) => states.push(value),
    (e) => assert.fail(e.message),
  );
  try {
    assert.equal(socket.url, "wss://home.example/api/stream");
    socket.onopen();
    assert.deepEqual(sent, [{ token: "only-in-header" }]);
    assert.equal(calls[0].headers.Authorization, "Bearer only-in-header");
    socket.onmessage({ data: JSON.stringify({ type: "changed" }) });
    socket.onmessage({ data: JSON.stringify({ type: "changed" }) });
    assert.equal(calls.length, 1);
    calls[0].resolve(Response.json({ asOf: 1 }));
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 2);
    assert.deepEqual(states, ["연결 중"]);
    calls[1].resolve(Response.json({ asOf: 2 }));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(updates, [{ asOf: 1 }, { asOf: 2 }]);
    assert.equal(states.at(-1), "변경 구독");
    socket.onmessage({data:JSON.stringify({type:"changed"})});
    socket.close();
    assert.equal(states.at(-1), "재접속 중");
    calls[2].resolve(Response.json({asOf:3}));
    await new Promise(r=>setImmediate(r));
    assert.equal(states.at(-1), "재접속 중");
  } finally {
    stream.close();
  }
});
