import axios from "axios";
import { z } from "zod";
import { outputSchema } from "./schema.js";

const MAX_TOKENS = 384;
const DEFAULT_TIMEOUT_MS = 3500;

class ConfigurationError extends Error {}

export function failureReason(error: unknown): string {
  if (error instanceof ConfigurationError) return "Invalid or missing model configuration";
  if (axios.isCancel(error)) return "Model deadline exceeded";
  if (error instanceof z.ZodError || error instanceof SyntaxError) return "Invalid model output";
  return "Model request failed";
}

function required(value: string | undefined): string {
  const input = value?.trim();
  if (!input || input === "sk-ant-your-api-key-here" || input === "sk-your-openai-key-here") {
    throw new ConfigurationError("Missing model configuration");
  }
  return input;
}

// Only an explicitly configured compatible endpoint gets the compatible key.
// Never forward the Anthropic or OpenAI key to a custom server.
function chatEndpoint(base: string) {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new ConfigurationError("Invalid AI_BASE_URL");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new ConfigurationError("Invalid AI_BASE_URL");
  }
  return { url: url.href.replace(/\/+$/, "") + "/chat/completions", local };
}

const claudeResponse = z.object({
  stop_reason: z.literal("end_turn"),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
const chatResponse = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    message: z.object({ content: z.string(), refusal: z.null().optional() }),
  })).length(1),
});

export async function requestDecision(
  system: string,
  input: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const provider = env.AI_PROVIDER?.trim() || "anthropic";
  const model = env.AI_MODEL?.trim();
  const format = env.AI_RESPONSE_FORMAT || "json_schema";
  if (format !== "json_schema" && format !== "json_object") {
    throw new ConfigurationError("Invalid AI_RESPONSE_FORMAT");
  }
  const timeout = Number(env.AI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 10000) {
    throw new ConfigurationError("Invalid AI_TIMEOUT_MS");
  }

  // One deadline including connection and body. No retries or redirects on the voice path.
  const options = {
    signal: AbortSignal.timeout(timeout),
    maxRedirects: 0,
    maxContentLength: 64 * 1024,
  };
  if (provider === "anthropic") {
    const response = await axios.post("https://api.anthropic.com/v1/messages", {
      model: model || "claude-haiku-4-5",
      max_tokens: MAX_TOKENS,
      system,
      ...(format === "json_schema" && {
        output_config: { format: { type: "json_schema", schema: outputSchema } },
      }),
      messages: [{ role: "user", content: input }],
    }, {
      ...options,
      headers: {
        "x-api-key": required(env.ANTHROPIC_API_KEY),
        "anthropic-version": "2023-06-01",
      },
    });
    const { content } = claudeResponse.parse(response.data);
    return content.filter(block => block.type === "text").map(block => block.text).join("");
  }

  if (provider !== "openai" && provider !== "compatible") {
    throw new ConfigurationError("Unsupported AI_PROVIDER");
  }
  const openai = provider === "openai";
  const key = openai ? required(env.OPENAI_API_KEY) : env.AI_API_KEY?.trim();
  const { url, local } = openai
    ? { url: "https://api.openai.com/v1/chat/completions", local: false }
    : chatEndpoint(required(env.AI_BASE_URL));
  const modelId = openai ? model || "gpt-6-luna" : required(model);
  const response = await axios.post(url, {
    model: modelId,
    messages: [{ role: "system", content: system }, { role: "user", content: input }],
    response_format: format === "json_schema"
      ? { type: format, json_schema: { name: "decision", strict: true, schema: outputSchema } }
      : { type: format },
    ...(openai ? { max_completion_tokens: MAX_TOKENS, store: false } : { max_tokens: MAX_TOKENS }),
    ...(openai && modelId === "gpt-6-luna" && { reasoning_effort: "none" }),
  }, {
    ...options,
    // A loopback model must not leak the prompt via HTTP_PROXY.
    ...(local && { proxy: false as const }),
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  });
  return chatResponse.parse(response.data).choices[0].message.content;
}
