const { test } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { textToTwimlSay, transcribeFromUrl, synthesizeSpeech } = require("../dist/voice-layer");
const { sendDTMF, initiateOutboundCall, normalizeSwissNumber } = require("../dist/telephony");
const { createCrmClient } = require("../dist/integrations/crm-client");

// Node runs this file in a separate process. Never use a developer's real credentials.
Object.assign(process.env, {
  BEXIO_API_KEY: "",
  HUBSPOT_ACCESS_TOKEN: "",
  MS_GRAPH_TOKEN: "  ",
  TWILIO_ACCOUNT_SID: "",
  OPENAI_API_KEY: "test-only",
  ELEVENLABS_API_KEY: "test-only",
  API_BASE_URL: "https://calls.example.ch",
});

test("disabled CRMs never send identifiers or attempt writes", async t => {
  const adapter = t.mock.fn(async () => { throw new Error("Unexpected request"); });
  const previous = axios.defaults.adapter;
  axios.defaults.adapter = adapter;
  t.after(() => { axios.defaults.adapter = previous; });

  const { bexio, lookupCustomerInBexio } = require("../dist/integrations/bexio");
  const { lookupCustomerInHubspot } = require("../dist/integrations/hubspot");
  const { lookupCustomerInMicrosoft } = require("../dist/integrations/microsoft");
  for (const lookup of [lookupCustomerInBexio, lookupCustomerInHubspot, lookupCustomerInMicrosoft]) {
    assert.deepEqual(await lookup("example@example.ch"), { found: false });
  }
  await assert.rejects(bexio.logCall({}), /disabled/);
  await assert.rejects(bexio.createFollowUpTask(1, "Task", "Description"), /disabled/);
  await assert.rejects(bexio.updateContactNotes(1, "Test"), /disabled/);
  assert.equal(adapter.mock.callCount(), 0);
});

test("CRM clients require HTTPS and give each request its own deadline without redirects", async () => {
  assert.equal(createCrmClient("http://example.ch", "token"), undefined);
  assert.equal(createCrmClient("https://user@example.ch", "token"), undefined);
  assert.equal(createCrmClient("https://example.ch", "your_bexio_api_key"), undefined);
  const client = createCrmClient("https://example.ch", "token");
  client.defaults.adapter = async config => ({ config, data: [] });
  const { config } = await client.get("/test");
  assert.equal(config.maxRedirects, 0);
  assert.ok(config.timeout > 0 && config.timeout <= 3000);
  assert.ok(config.signal instanceof AbortSignal);
  assert.notEqual((await client.get("/second")).config.signal, config.signal);
});

test("recording downloads require a configured exact HTTPS origin", async t => {
  const get = t.mock.method(axios, "get", async () => { throw new Error("Unexpected request"); });
  process.env.RECORDING_ORIGIN = "";
  await assert.rejects(transcribeFromUrl("https://media.example.ch/a.wav"), /HTTPS origin/);
  process.env.RECORDING_ORIGIN = "https://media.example.ch";
  for (const url of [
    "http://media.example.ch/a.wav", "https://media.example.ch:9443/a.wav",
    "https://media.example.ch.other.ch", "https://user@media.example.ch",
    "blob:https://media.example.ch/test", "not a URL",
  ]) {
    await assert.rejects(transcribeFromUrl(url), /HTTPS origin/);
  }
  assert.equal(get.mock.callCount(), 0);
});

test("only audio is forwarded for transcription, with bounded requests and no redirects", async t => {
  process.env.RECORDING_ORIGIN = "https://media.example.ch";
  const recording = "https://media.example.ch/a.wav";
  const get = t.mock.method(axios, "get", async () => ({
    headers: { "content-type": "audio/wav" }, data: Buffer.from("audio"),
  }));
  const post = t.mock.method(axios, "post", async () => ({ data: { text: "Hallo" } }));
  get.mock.mockImplementationOnce(async () => ({ headers: { "content-type": "text/html" } }));
  await assert.rejects(transcribeFromUrl(recording), /audio recording/);
  assert.equal(post.mock.callCount(), 0);
  assert.equal((await transcribeFromUrl(recording)).text, "Hallo");
  const download = get.mock.calls[1].arguments[1];
  assert.equal(download.maxContentLength, 10 * 1024 * 1024);
  for (const options of [download, post.mock.calls[0].arguments[2]]) {
    assert.equal(options.maxRedirects, 0);
    assert.ok(options.timeout > 0 && options.signal);
  }
});

test("synthesis errors hide credentials and provider payloads", async t => {
  const post = t.mock.method(axios, "post", async () => { throw new Error("secret"); });
  await assert.rejects(synthesizeSpeech("hello", { language: "fr", voiceId: "test" }), {
    message: "Speech synthesis failed",
  });
  assert.equal(post.mock.calls[0].arguments[2].maxRedirects, 0);
});

test("TwiML keeps speech as text and refuses non-DTMF characters", async () => {
  assert.equal(await textToTwimlSay("Grüezi 👋\x00 & </Say><Hangup/>", "de-CH"),
    '<Say language="de-DE">Grüezi 👋 &amp; &lt;/Say&gt;&lt;Hangup/&gt;</Say>');
  await assert.rejects(sendDTMF("CA0", '1"/><Hangup/>'), /Invalid DTMF/);
});

test("outbound SDK checks Swiss numbers and callback origins before dialling", async () => {
  const request = { from: "+41440000000", to: "079 000 00 00", goal: "Test" };
  assert.equal(normalizeSwissNumber("+41 (0)79 000 00 00"), "+41790000000");
  await assert.rejects(initiateOutboundCall({ ...request, to: "+1234" }), /Swiss destination/);
  await assert.rejects(initiateOutboundCall({ ...request, callbackUrl: "https://other.ch" }), /HTTPS origin/);
});
