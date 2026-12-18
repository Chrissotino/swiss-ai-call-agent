const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

test("stdio tools use the same decision policy, limit input, and identify simulations", async t => {
  const client = new Client({ name: "offline-tests", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["dist/mcp-server/index.js"],
    env: { AI_PROVIDER: "demo", DOTENV_CONFIG_PATH: "/dev/null" }, stderr: "ignore",
  });
  await client.connect(transport);
  t.after(() => client.close());
  const call = (name, input) => client.callTool({ name, arguments: input });
  const parse = result => JSON.parse(result.content[0].text);
  const args = { callId: "test", callType: "inbound", goal: "Hilfe", transcript: [] };
  const demo = parse(await call("analyse_call", args));
  assert.equal(demo.source, "demo");
  assert.ok(demo.decisionMs >= 0);
  const handover = parse(await call("analyse_call", {
    ...args, transcript: [{ role: "customer", text: "Ich möchte mit einem Menschen sprechen." }],
  }));
  assert.equal(handover.source, "rule");
  assert.equal(handover.requiresHumanHandover, true);
  assert.equal(handover.requiresSupervisorReview, false);
  assert.equal((await call("analyse_call", { ...args, goal: "x".repeat(513) })).isError, true);
  const ticket = parse(await call("create_ticket", { callId: "test", summary: "Example" }));
  assert.equal(ticket.simulated, true);
  assert.equal(ticket.status, "draft");
});
