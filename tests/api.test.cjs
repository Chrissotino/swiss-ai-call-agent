const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { getExpectedTwilioSignature } = require("twilio");
const { createApp } = require("../dist/api/index.js");

const apiToken = "a".repeat(32);
const twilioAuthToken = "b".repeat(32);
const baseUrl = "https://calls.example.com";
const inbound = "/webhooks/twilio/inbound";
const CallSid = "CA" + "1".repeat(32);
const decision = { action: "continue", confidence: 99, reasoning: "OK", responseText: "Guten Tag!", source: "model" };

async function serve(t, options = {}) {
  const app = createApp({ apiToken, twilioAuthToken, baseUrl, decide: async () => decision, ...options });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const request = (path, init) => fetch(url + path, init);
  const api = (path, data) => request("/calls" + path, {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const hook = (path, data, signature = getExpectedTwilioSignature(twilioAuthToken, baseUrl + path, data)) =>
    request(path, {
      method: "POST",
      headers: { "X-Twilio-Signature": signature },
      body: new URLSearchParams(data),
    });
  return { request, api, hook };
}

test("health is public, while call routes never accept missing, invalid or weak credentials", async t => {
  const { request, api } = await serve(t);
  assert.equal((await request("/health")).status, 200);
  for (const path of ["/calls", "/CALLS", "/calls/xyz"]) {
    const response = await request(path, { headers: { Origin: "https://other.example" } });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  const invalid = await request("/calls/start", {
    method: "POST", headers: { Authorization: "Bearer " + "c".repeat(32) },
  });
  assert.equal(invalid.status, 401);
  const response = await api("");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { calls: [], total: 0 });
  for (const config of [
    { apiToken: "", twilioAuthToken: "" },
    { apiToken: "x".repeat(31), baseUrl: "http://calls.example.com" },
  ]) {
    const disabled = await serve(t, config);
    assert.equal((await disabled.api("")).status, 503);
    assert.equal((await disabled.hook(inbound, { CallSid })).status, 503);
  }
});

test("request validation limits input and never echoes malformed body data", async t => {
  const { api, request } = await serve(t);
  for (const input of [{}, { goal: " " }, { goal: "x", language: "xyz" }, { goal: "x", extra: 1 }]) {
    assert.equal((await api("/start", input)).status, 400);
  }
  assert.equal((await api("/start", { goal: "a".repeat(17000) })).status, 413);
  const bad = await request("/calls/start", {
    method: "POST", headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
    body: '{"goal":"private',
  });
  assert.equal(bad.status, 400);
  assert.doesNotMatch(await bad.text(), /private/);
  for (const input of [{ role: "system", text: "x" }, { role: "customer", text: "a".repeat(2001) }]) {
    assert.equal((await api("/x/utterance", input)).status, 400);
  }
});

test("REST stores both sides, times the decision, and forbids concurrent or terminal mutation", { timeout: 5000 }, async t => {
  let resolveDecision;
  let started;
  const context = new Promise(resolve => { started = resolve; });
  const { api } = await serve(t, {
    decide: input => new Promise(resolve => { resolveDecision = resolve; started(input); }),
  });
  const start = await api("/start", { goal: "Termin", customerPhone: "+41441234567" });
  assert.equal(start.status, 201);
  const path = "/" + (await start.json()).callId;
  const say = input => api(path + "/utterance", input);
  const intro = { role: "agent", text: "Grüezi" };
  assert.equal((await say(intro)).status, 200);
  const question = { role: "customer", text: "Hallo" };
  const pending = say(question);
  assert.deepEqual((await context).transcript, [intro, question]);
  assert.equal((await say(question)).status, 409);
  assert.equal((await api(path + "/end", {})).status, 409);
  resolveDecision(decision);
  const response = await pending;
  const result = await response.json();
  assert.equal(result.decision.source, "model");
  assert.ok(result.decisionMs >= 0);
  assert.equal(result.decisionCount, 1);
  assert.equal(response.headers.get("server-timing"), "decision;dur=" + result.decisionMs);
  const { calls } = await (await api("")).json();
  assert.equal(calls[0].lastDecisionMs, result.decisionMs);
  assert.equal(calls[0].decisionCount, 1);
  assert.equal(calls[0].customerPhone, undefined);
  await say({ role: "agent", text: decision.responseText });
  const call = await (await api(path)).json();
  assert.equal(call.requiresSupervisorReview, false);
  assert.equal(call.requiresHumanHandover, false);
  assert.deepEqual(call.transcript.map(m => m.text), [intro.text, question.text, decision.responseText]);
  assert.equal((await api(path + "/end", {})).status, 200);
  assert.equal((await say(question)).status, 409);
});

test("REST failures release the session without committing a half-turn or leaking errors", async t => {
  let count = 0;
  const { api } = await serve(t, { decide: async () => {
    if (!count++) throw new Error("private credential");
    return { ...decision, action: "escalate_to_human" };
  } });
  const { callId } = await (await api("/start", { goal: "Hilfe" })).json();
  const say = () => api("/" + callId + "/utterance", { role: "customer", text: "Bitte helfen" });
  const failure = await say();
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), /private credential/);
  const result = await (await say()).json();
  assert.equal(result.requiresHumanHandover, true);
  assert.equal(result.callStatus, "escalated");
  const call = await (await api("/" + callId)).json();
  assert.equal(call.transcript.length, 2);
  assert.equal(call.requiresHumanHandover, true);
  assert.equal((await api("/" + callId + "/end", {})).status, 409);
});

test("Twilio only accepts signed, unmodified forms at the configured public URL", async t => {
  const missingToken = await serve(t, { twilioAuthToken: "your_twilio_auth_token" });
  assert.equal((await missingToken.hook(inbound, { CallSid })).status, 503);
  const { hook, request, api } = await serve(t);
  const signature = getExpectedTwilioSignature(twilioAuthToken, baseUrl + inbound, { CallSid });
  assert.equal((await hook(inbound, { CallSid }, "")).status, 403);
  assert.equal((await hook(inbound, { CallSid, From: "+410" }, signature)).status, 403);
  assert.equal((await hook(inbound + "?changed=1", { CallSid }, signature)).status, 403);
  assert.equal((await request(inbound, { method: "POST", body: "{}" })).status, 415);
  const duplicates = await request(inbound, {
    method: "POST", headers: { "X-Twilio-Signature": signature },
    body: new URLSearchParams([["CallSid", CallSid], ["CallSid", CallSid]]),
  });
  assert.equal(duplicates.status, 400);
  assert.equal((await (await api("")).json()).total, 0);
});

function action(xml) {
  const match = xml.match(/action="(\/webhooks\/twilio\/speech\?turn=[\da-f-]+)"/);
  assert.ok(match, "Gather must include a per-turn action URL");
  return match[1];
}

test("Twilio escapes model XML, handles retries and consumes each signed turn once", async t => {
  const contexts = [];
  const { hook, api } = await serve(t, { decide: async context => {
    contexts.push(context);
    if (contexts.length === 1) return { ...decision, responseText: "A&B \u0000</Say><Dial>123</Dial>" };
    return { ...decision, action: "end_call" };
  } });
  const answer = () => hook(inbound, { CallSid, From: "+41441234567" }).then(response => response.text());
  const greeting = await answer();
  assert.equal((await api("/" + CallSid + "/end", {})).status, 403);
  assert.equal((await api("/" + CallSid + "/utterance", { role: "customer", text: "Hallo" })).status, 403);
  assert.match(greeting, /speechTimeout="auto"/);
  assert.match(greeting, /actionOnEmptyResult="true"/);
  assert.equal(await answer(), greeting);
  const say = path => hook(path, { CallSid, SpeechResult: "Grüezi" });
  const first = action(greeting);
  const reply = await say(first);
  assert.match(reply.headers.get("server-timing"), /^decision;dur=\d+$/);
  const xml = await reply.text();
  assert.doesNotMatch(xml, /<Dial>|\u0000/);
  assert.match(xml, /A&amp;B .*&lt;Dial&gt;/);
  assert.equal(contexts[0].customerData.language, "de-CH");
  const replay = await answer();
  assert.match(replay, /<Hangup/);
  assert.doesNotMatch(replay, /Dial|turn=/);
  const second = action(xml);
  assert.notEqual(first, second);
  assert.match(await (await say(first)).text(), /<Hangup/);
  assert.equal(contexts.length, 1);
  assert.match(await (await say(second)).text(), /<Hangup/);
  assert.match(await answer(), /<Hangup/);
  assert.equal((await (await api("/" + CallSid)).json()).status, "completed");
  assert.equal(contexts.length, 2);
  assert.equal((await (await api("/" + CallSid)).json()).decisionCount, 2);
});

test("Twilio closes the session safely on silence and unexpected provider errors", async t => {
  const { hook, api } = await serve(t, { decide: async () => { throw new Error("sensitive"); } });
  for (const [id, status] of [["2", "completed"], ["3", "failed"]]) {
    const sid = "CA" + id.repeat(32);
    const greeting = await (await hook(inbound, { CallSid: sid })).text();
    const fields = status === "completed" ? {} : { SpeechResult: "Hallo" };
    const xml = await (await hook(action(greeting), { CallSid: sid, ...fields })).text();
    assert.match(xml, /<Hangup/);
    assert.doesNotMatch(xml, /sensitive/);
    assert.equal((await (await api("/" + sid)).json()).status, status);
  }
});

test("in-memory storage is bounded and refuses to replace a live session", () => {
  const { CallRegistry } = require("../dist/api/calls.js");
  const registry = new CallRegistry();
  const input = { callType: "outbound", language: "it", goal: "Test" };
  assert.equal(registry.start("0", input), true);
  const session = registry.get("0");
  for (let i = 0; i < 70; i++) session.recordAgent(String(i));
  assert.equal(session.call.transcript.length, 64);
  assert.equal(session.call.transcript[0].text, "6");
  assert.equal(registry.start("0", input), false);
  for (let i = 1; i < 250; i++) assert.equal(registry.start(String(i), input), true);
  assert.equal(registry.start("250", input), false);
  assert.equal(registry.get("0"), session);
});

test("the signed speech path uses the local handover rule and ends without a model", async t => {
  const { makeDecision } = require("../dist/decision-engine/engine.js");
  const { hook, api } = await serve(t, { decide: context => makeDecision(context, {}) });
  const sid = CallSid.toLowerCase();
  const greeting = await (await hook(inbound, { CallSid: sid })).text();
  assert.equal((await api("/" + sid + "/end", {})).status, 403);
  const reply = await hook(action(greeting), {
    CallSid: sid, SpeechResult: "Ich möchte mit einem Menschen sprechen.",
  });
  const xml = await reply.text();
  assert.match(xml, /<Hangup/);
  assert.doesNotMatch(xml, /<Gather|<Dial/);
  const detail = await (await api("/" + sid)).json();
  assert.equal(detail.status, "escalated");
  assert.equal(detail.requiresHumanHandover, true);
  assert.equal(detail.lastDecision.source, "rule");
});
