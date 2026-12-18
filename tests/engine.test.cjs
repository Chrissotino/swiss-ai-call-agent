const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const axios = require("axios");
const { makeDecision, shouldEscalate, requiresReview } = require("../dist/decision-engine/engine.js");

const context = {
  callId: "private-id", callType: "inbound", goal: "Lieferung",
  customerData: { language: "de-CH", name: "Private Name", company: "Private AG", history: ["internal"] },
  transcript: [{ role: "customer", text: "Wann kommt meine Bestellung?" }],
};
const decision = { action: "continue", confidence: 92, responseText: "Grüezi", reasoning: "Question" };
const anthropic = { ANTHROPIC_API_KEY: "anthropic-test" };
const openai = { AI_PROVIDER: "openai", OPENAI_API_KEY: "openai-test" };
const compatible = { AI_PROVIDER: "compatible", AI_MODEL: "local:test", AI_BASE_URL: "http://127.0.0.1:11434/v1/" };
const message = (content, finish_reason = "stop") => ({
  choices: [{ finish_reason, message: { content } }],
});
function assertFallback(result) {
  assert.equal(result.source, "fallback");
  assert.equal(result.action, "escalate_to_human");
  assert.deepEqual(result.followUpTasks, []);
  assert.equal(result.confidence, 0);
}

test("Claude receives bounded recent dialogue without CRM metadata, obvious email or Swiss phone", async t => {
  const post = t.mock.method(axios, "post", async () => ({
    data: { stop_reason: "end_turn", content: [
      { type: "thinking" }, { type: "text", text: "```json\n" + JSON.stringify(decision) + "\n```" },
    ] },
  }));
  const transcript = Array.from({ length: 24 }, (_, i) => ({ role: "customer", text: "Turn " + i }));
  transcript.push({ role: "customer", text: "Mail name@example.ch, Tel. +41 79 123 45 67", timestamp: "secret" });
  const result = await makeDecision({ ...context, transcript, goal: "Rückruf 044 222 33 44" }, anthropic);
  assert.deepEqual(result, { ...decision, source: "model", followUpTasks: [] });
  const [url, body, options] = post.mock.calls[0].arguments;
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(options.headers["x-api-key"], "anthropic-test");
  assert.equal(body.model, "claude-haiku-4-5");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.output_config.format.schema.additionalProperties, false);
  const input = JSON.parse(body.messages[0].content);
  assert.equal(input.transcript.length, 12);
  assert.equal(input.transcript[0].text, "Turn 13");
  assert.equal(input.transcript.at(-1).text, "Mail [email], Tel. [phone]");
  assert.equal(input.goal, "Rückruf [phone]");
  assert.doesNotMatch(JSON.stringify(body), /private|internal|secret|example\.ch/i);
  assert.equal(options.maxRedirects, 0);
  assert.ok(options.signal instanceof AbortSignal);
  await makeDecision({ ...context, transcript: transcript.map(m => ({ ...m, text: "a".repeat(2000) })) }, anthropic);
  assert.equal(JSON.parse(post.mock.calls[1].arguments[1].messages[0].content).transcript.length, 3);
});

test("OpenAI has its own endpoint, token and model, compatible endpoints never inherit cloud keys", async t => {
  const post = t.mock.method(axios, "post", async () => ({ data: message(JSON.stringify(decision)) }));
  const env = { ...anthropic, ...openai, AI_BASE_URL: "https://unrelated.example/v1", AI_API_KEY: "third" };
  assert.equal((await makeDecision(context, env)).source, "model");
  const [url, body, options] = post.mock.calls[0].arguments;
  assert.equal(url, "https://api.openai.com/v1/chat/completions");
  assert.equal(body.store, false);
  assert.equal(body.response_format.json_schema.strict, true);
  assert.ok(body.response_format.json_schema.schema.required.includes("reasoning"));
  assert.equal(body.reasoning_effort, "none");
  assert.equal(options.headers.Authorization, "Bearer openai-test");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
  assert.equal((await makeDecision(context, { ...anthropic, ...openai, ...compatible })).source, "model");
  const [local, localBody, localOptions] = post.mock.calls[1].arguments;
  assert.equal(local, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(localBody.model, compatible.AI_MODEL);
  assert.equal(localBody.response_format.type, "json_schema");
  assert.equal(localOptions.proxy, false);
  assert.deepEqual(localOptions.headers, {});
  await makeDecision(context, { ...env, AI_PROVIDER: "compatible" });
  assert.equal(post.mock.callCount(), 2, "compatible model name is mandatory");
  await makeDecision(context, { ...env, AI_PROVIDER: "compatible", AI_MODEL: "test" });
  assert.deepEqual(post.mock.calls[2].arguments[2].headers, { Authorization: "Bearer third" });
  await makeDecision(context, { ...compatible, AI_RESPONSE_FORMAT: "json_object" });
  assert.deepEqual(post.mock.calls[3].arguments[1].response_format, { type: "json_object" });
});

test("unknown provider, missing credentials, invalid budgets and unsafe remote URLs fail closed", async t => {
  const post = t.mock.method(axios, "post", async () => assert.fail("unexpected network call"));
  for (const env of [
    {}, { AI_PROVIDER: "openai" }, { AI_PROVIDER: "wrong" },
    { ANTHROPIC_API_KEY: "sk-ant-your-api-key-here" }, { ...openai, OPENAI_API_KEY: "sk-your-openai-key-here" },
    { ...anthropic, AI_RESPONSE_FORMAT: "text" },
    ...["0", "NaN", "10001"].map(AI_TIMEOUT_MS => ({ ...openai, AI_TIMEOUT_MS })),
    ...["http://other.example", "http://localhost.example", "file:///foo", "https://key@host",
        "https://host/api?secret", "https://host/#frag", "bad url"].map(AI_BASE_URL => ({ ...compatible, AI_BASE_URL })),
  ]) assertFallback(await makeDecision(context, env));
  assert.equal(post.mock.callCount(), 0);
});

test("malformed, truncated and out-of-policy responses cannot issue actions or expose errors", async t => {
  let data;
  const post = t.mock.method(axios, "post", async () => ({ data }));
  for (const invalid of [
    { action: "dial" }, { confidence: "99" }, { confidence: -1 }, { confidence: 101 },
    { responseText: " " }, { responseText: "a".repeat(601) }, { reasoning: null },
    { followUpTasks: ["a", "b", "c", "d", "e"] }, { url: "unexpected" }, { source: "rule" },
  ]) {
    data = message(JSON.stringify({ ...decision, ...invalid }));
    assertFallback(await makeDecision(context, openai));
  }
  for (data of [{}, message("bad json"), message(JSON.stringify(decision), "length")]) {
    assertFallback(await makeDecision(context, openai));
  }
  post.mock.mockImplementation(async () => { throw new Error("secret credentials"); });
  const result = await makeDecision(context, openai);
  assertFallback(result);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test("confidence and side-effect rules override suggestions before speech", async t => {
  const low = { ...decision, confidence: 69, action: "update_crm", followUpTasks: ["Write"], responseText: "Done" };
  t.mock.method(axios, "post", async () => ({ data: message(JSON.stringify(low)) }));
  const result = await makeDecision(context, openai);
  assert.equal(result.source, "model");
  assert.equal(result.action, "escalate_to_human");
  assert.notEqual(result.responseText, "Done");
  assert.deepEqual(result.followUpTasks, []);
  assert.equal(shouldEscalate(result), true);
  assert.equal(requiresReview(result), false);
  for (const confidence of [70, 89, 90, 100]) {
    assert.equal(shouldEscalate({ ...decision, confidence }), false);
    assert.equal(requiresReview({ ...decision, confidence }), confidence < 90);
  }
  for (const action of ["update_crm", "schedule_callback", "create_ticket"]) {
    assert.equal(requiresReview({ ...decision, action }), true);
  }
});

test("explicit handover in four languages and the offline demo need no model request", async t => {
  const post = t.mock.method(axios, "post", async () => assert.fail("unexpected network call"));
  for (const [language, text] of [
    ["de", "Ich möchte mit einem Menschen sprechen."], ["de-CH", "Ich wott mit eme Mönsch rede"],
    ["fr", "Je voudrais parler à une personne"], ["it", "Vorrei parlare con un operatore!"],
  ]) {
    const result = await makeDecision({
      ...context, customerData: { language }, transcript: [{ role: "customer", text }],
    }, openai);
    assert.equal(result.source, "rule");
    assert.equal(shouldEscalate(result), true);
  }
  const transcript = [{ role: "customer", text: "Ich möchte nicht mit einem Menschen sprechen." }];
  const demo = await makeDecision({ ...context, transcript }, { AI_PROVIDER: "demo" });
  assert.equal(demo.source, "demo");
  assert.equal(shouldEscalate(demo), false);
  assert.equal(post.mock.callCount(), 0);
});

test("a loopback model can reply over HTTP, redirects, oversized responses and stalled bodies stop safely", async t => {
  let count = 0;
  const server = createServer((req, res) => {
    count++;
    assert.equal(req.url, "/v1/chat/completions");
    req.resume();
    if (count === 1) return res.end(JSON.stringify(message(JSON.stringify(decision))));
    if (count === 2) return res.writeHead(307, { location: "/redirected" }).end();
    if (count === 3) return res.end(" ".repeat(65536) + JSON.stringify(message(JSON.stringify(decision))));
    res.write("{");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { ...compatible, AI_BASE_URL: "http://127.0.0.1:" + server.address().port + "/v1" };
  assert.equal((await makeDecision(context, env)).source, "model");
  assertFallback(await makeDecision(context, env));
  assertFallback(await makeDecision(context, env));
  const start = performance.now();
  const result = await makeDecision(context, { ...env, AI_TIMEOUT_MS: "150" });
  assertFallback(result);
  assert.ok(performance.now() - start < 1500);
  assert.equal(count, 4);
});
