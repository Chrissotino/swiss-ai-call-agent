require("dotenv/config");
const { makeDecision } = require("../dist/decision-engine/engine.js");

async function benchmark() {
  const count = Number(process.argv[2] ?? 5);
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error("Expected a sample count between 1 and 100");
  }

  const times = [];
  const provider = process.env.AI_PROVIDER?.trim() || "anthropic";
  const context = {
    callId: "benchmark",
    callType: "inbound",
    goal: "Kundenanfrage aufnehmen",
    customerData: { language: "de-CH" },
    transcript: [{ role: "customer", text: "Ich möchte den Liefertermin ändern. Was brauchen Sie von mir?" }],
  };
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    const result = await makeDecision(context);
    if (result.source === "model" || result.source === "demo") {
      times.push(performance.now() - start);
    } else {
      // Stop on the first failure to avoid repeated requests with broken settings.
      console.error("Measurement stopped:", result.reasoning);
      process.exitCode = 1;
      break;
    }
  }
  times.sort((a, b) => a - b);
  const percentile = p => Number(times[Math.ceil(times.length * p) - 1].toFixed(2));
  console.log(JSON.stringify({
    provider, requested: count, successful: times.length,
    ...(times.length && { p50Ms: percentile(0.50), p95Ms: percentile(0.95) }),
  }));
}
benchmark().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
