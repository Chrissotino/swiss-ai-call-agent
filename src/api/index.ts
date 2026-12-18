import "dotenv/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { z } from "zod";
import { makeDecision } from "../decision-engine/engine.js";
import { CallRegistry, type Decide, speechText, startSchema, utteranceSchema } from "./calls.js";
import { verifyTwilio, voiceResponse } from "./twilio.js";

interface AppOptions {
  apiToken?: string;
  twilioAuthToken?: string;
  baseUrl?: string;
  decide?: Decide;
}

function authenticate(token?: string): RequestHandler {
  const expected = token && /^[!-~]{32,}$/.test(token) ? Buffer.from(token) : undefined;
  return (req, res, next) => {
    if (!expected) return res.status(503).json({ error: "API authentication not configured" });
    const value = /^Bearer ([!-~]+)$/i.exec(req.get("authorization") ?? "")?.[1];
    const supplied = Buffer.from(value ?? "");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      res.set("WWW-Authenticate", "Bearer");
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };
}

const twilioCallId = /^CA[0-9a-f]{32}$/i;
const inboundSchema = z.object({
  CallSid: z.string().regex(twilioCallId),
  From: z.string().max(64).optional(),
});
const greeting = "Guten Tag, hier ist der KI-Telefonassistent. Wie kann ich Ihnen helfen?";
const unavailable = "Entschuldigung, ich kann Ihr Anliegen gerade nicht bearbeiten. Bitte versuchen Sie es später erneut.";

export function createApp({
  apiToken = process.env.API_TOKEN,
  twilioAuthToken = process.env.TWILIO_AUTH_TOKEN,
  baseUrl = process.env.API_BASE_URL,
  decide = makeDecision,
}: AppOptions = {}) {
  const app = express();
  const registry = new CallRegistry();
  app.disable("x-powered-by");
  app.disable("etag");
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "swiss-ai-call-agent-api", timestamp: new Date().toISOString() });
  });

  // Mount auth before body parsing, including all nested /calls routes.
  const calls = express.Router();
  app.use("/calls", authenticate(apiToken), express.json({ limit: "16kb", inflate: false }), calls);

  calls.post("/start", (req, res) => {
    const input = startSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid call details" });
    const callId = randomUUID();
    if (!registry.start(callId, input.data)) return res.status(503).json({ error: "Call capacity reached" });
    return res.status(201).json({ callId, status: "active" });
  });

  calls.get("/", (_req, res) => {
    const list = registry.list();
    res.json({ calls: list, total: list.length });
  });

  calls.get("/:callId", (req, res) => {
    const session = registry.get(req.params.callId);
    if (!session) return res.status(404).json({ error: "Call not found" });
    return res.json(session.details);
  });

  // Only signed Twilio requests may advance a live phone conversation.
  calls.post(["/:callId/end", "/:callId/utterance"], (req, res, next) => {
    if (twilioCallId.test(req.params.callId)) {
      return res.status(403).json({ error: "Read-only telephony session" });
    }
    next();
  });

  calls.post("/:callId/end", (req, res) => {
    const session = registry.get(req.params.callId);
    if (!session) return res.status(404).json({ error: "Call not found" });
    if (!session.available) return res.status(409).json({ error: "Call busy or ended" });
    session.finish("completed");
    const { callId, status, endedAt } = session.call;
    return res.json({ callId, status, endedAt });
  });

  calls.post("/:callId/utterance", async (req, res, next) => {
    const input = utteranceSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid utterance" });
    const session = registry.get(req.params.callId);
    if (!session) return res.status(404).json({ error: "Call not found" });
    if (!session.available) return res.status(409).json({ error: "Call busy or ended" });

    if (input.data.role === "agent") {
      session.recordAgent(input.data.text);
      return res.json({ callId: session.call.callId, callStatus: session.call.status });
    }

    try {
      const result = await session.respond(input.data.text, decide);
      res.set("Server-Timing", `decision;dur=${result.decisionMs}`);
      return res.json(result);
    } catch (error) {
      next(error);
    }
  });

  const twilio = express.Router();
  app.use("/webhooks/twilio",
    express.urlencoded({ extended: false, inflate: false, limit: "32kb", parameterLimit: 128 }),
    verifyTwilio({ authToken: twilioAuthToken, baseUrl }),
    twilio,
  );

  twilio.post("/inbound", (req, res) => {
    const body = inboundSchema.safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    const { CallSid, From } = body.data;
    res.type("text/xml");
    if (!registry.get(CallSid)) registry.start(CallSid, {
      callType: "inbound", goal: "Handle inbound customer inquiry", customerPhone: From, language: "de-CH",
    });
    const session = registry.get(CallSid);
    // A retry may repeat the greeting, never disclose a later reply or its turn ID.
    if (!session?.available || session.call.lastDecision) return res.send(voiceResponse(unavailable));

    session.twilioTurn ??= randomUUID();
    return res.send(voiceResponse(greeting, session.twilioTurn));
  });

  twilio.post("/speech", async (req, res) => {
    const body = inboundSchema.safeParse(req.body);
    res.type("text/xml");
    if (!body.success) return res.send(voiceResponse(unavailable));
    const session = registry.get(body.data.CallSid);
    // The per-Gather identifier is part of the signed URL. Consume it before
    // awaiting the model to prevent retries from submitting a turn twice.
    if (!session?.available || !session.twilioTurn || session.twilioTurn !== req.query.turn) {
      return res.send(voiceResponse(unavailable));
    }
    session.twilioTurn = undefined;
    const speech = speechText.safeParse(req.body.SpeechResult);
    if (!speech.success) {
      session.finish("completed");
      return res.send(voiceResponse("Entschuldigung, ich habe Sie nicht verstanden. Bitte rufen Sie erneut an."));
    }

    try {
      const result = await session.respond(speech.data, decide);
      res.set("Server-Timing", `decision;dur=${result.decisionMs}`);
      if (result.callStatus === "active") session.twilioTurn = randomUUID();
      return res.send(voiceResponse(result.decision.responseText, session.twilioTurn));
    } catch {
      session.finish("failed");
      return res.send(voiceResponse(unavailable));
    }
  });

  // Neither body-parser diagnostics nor provider exceptions should echo
  // request bodies, stack traces or credentials back to callers.
  const safeError: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = [400, 413, 415].includes(error?.status) ? error.status : 500;
    res.status(status).json({ error: status === 500 ? "Internal server error" : "Invalid request" });
  };
  app.use(safeError);
  return app;
}

const app = createApp();
if (require.main === module) {
  const port = z.coerce.number().int().min(1).max(65535).parse(process.env.API_PORT ?? 3001);
  const host = process.env.API_HOST || "127.0.0.1";
  app.listen(port, host, () => console.log(`[API] Listening on ${host}:${port}`));
}

export default app;
