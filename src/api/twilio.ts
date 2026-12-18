import type { RequestHandler } from "express";
import twilio from "twilio";
import { webhookOrigin } from "../telephony/origin.js";
import { sanitizeSpeechText } from "../voice-layer/xml.js";

export function verifyTwilio(config: { authToken?: string; baseUrl?: string }): RequestHandler {
  const origin = webhookOrigin(config.baseUrl);
  const token = config.authToken?.trim();
  return (req, res, next) => {
    if (!origin || !token || token.length < 32) return res.sendStatus(503);
    if (!req.is("application/x-www-form-urlencoded")) return res.sendStatus(415);
    if (!req.originalUrl.startsWith("/") || !req.body ||
        Object.values(req.body).some(value => typeof value !== "string")) {
      return res.sendStatus(400);
    }

    // Twilio signs the public URL and every form field. Never infer it from Host or proxy headers.
    const signature = req.get("X-Twilio-Signature");
    if (!signature || !twilio.validateRequest(token, signature, origin + req.originalUrl, req.body)) {
      return res.sendStatus(403);
    }
    next();
  };
}

export function voiceResponse(message: string, nextTurn?: string): string {
  const response = new twilio.twiml.VoiceResponse();
  // The Twilio SDK supports de-DE for both Gather and Say. Keep de-CH in the call context.
  const language = "de-DE";
  const prompt = nextTurn ? response.gather({
    action: `/webhooks/twilio/speech?turn=${nextTurn}`,
    actionOnEmptyResult: true,
    input: ["speech"],
    language,
    speechTimeout: "auto",
  }) : response;
  prompt.say({ language }, sanitizeSpeechText(message));
  if (!nextTurn) response.hangup();
  return response.toString();
}
