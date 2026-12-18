const { readFileSync, writeFileSync } = require("node:fs");
const { randomBytes } = require("node:crypto");

const template = readFileSync(".env.example", "utf8");
const config = template.replace(/^API_TOKEN=$/m, "API_TOKEN=" + randomBytes(32).toString("hex"));
try {
  writeFileSync(".env", config, { flag: "wx", mode: 0o600 });
  console.log("Created .env for the offline demo. Use its API_TOKEN to sign in to the dashboard.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Existing .env left unchanged. Check API_TOKEN and AI_PROVIDER against .env.example.");
}
