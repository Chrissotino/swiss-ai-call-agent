import "dotenv/config";
import axios from "axios";
import twilio from "twilio";
import { trustedUrl } from "../telephony/origin.js";
import { sanitizeSpeechText } from "./xml.js";

// An absolute deadline also covers a peer that keeps the socket open by trickling data.
function audioRequestOptions(timeout = 10_000) {
  return {
    timeout,
    signal: AbortSignal.timeout(timeout),
    maxRedirects: 0,
    maxContentLength: 10 * 1024 * 1024,
  };
}

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

export type SupportedLanguage = "de" | "de-CH" | "fr" | "it";

export interface TranscriptionResult {
  text: string;
  language: string;
  confidence?: number;
  durationMs?: number;
}

export interface TTSOptions {
  language: SupportedLanguage;
  voiceId?: string;
  speed?: number;
  pitch?: number;
}

// ─────────────────────────────────────────────────────────────
// Language → Voice ID mappings (ElevenLabs)
// ─────────────────────────────────────────────────────────────

const ELEVENLABS_VOICE_MAP: Record<SupportedLanguage, string> = {
  "de-CH": process.env.ELEVENLABS_VOICE_ID_DE?.trim() || "21m00Tcm4TlvDq8ikWAM",
  de: process.env.ELEVENLABS_VOICE_ID_DE?.trim() || "21m00Tcm4TlvDq8ikWAM",
  fr: process.env.ELEVENLABS_VOICE_ID_FR?.trim() || "AZnzlk1XvdvUeBnXmlld",
  it: process.env.ELEVENLABS_VOICE_ID_IT?.trim() || "EXAVITQu4vr4xnSDxMaL",
};

// ─────────────────────────────────────────────────────────────
// STT: Speech-to-Text
// ─────────────────────────────────────────────────────────────

/**
 * Transcribe audio using OpenAI Whisper API.
 * Pass an audio buffer (e.g., from Twilio recording) and get text back.
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  language?: SupportedLanguage
): Promise<TranscriptionResult> {
  const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  if (!OPENAI_API_KEY?.trim()) {
    throw new Error("OPENAI_API_KEY is not set");
  }

  const FormData = (await import("form-data")).default;
  const form = new FormData();
  form.append("file", audioBuffer, { filename: "audio.wav", contentType: "audio/wav" });
  form.append("model", "whisper-1");
  if (language) {
    // Map de-CH to de for Whisper (it understands Swiss German)
    form.append("language", language === "de-CH" ? "de" : language);
  }
  form.append("response_format", "verbose_json");

  const startTime = Date.now();
  const response = await axios.post(
    "https://api.openai.com/v1/audio/transcriptions",
    form,
    {
      ...audioRequestOptions(25_000),
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        ...form.getHeaders(),
      },
    }
  ).catch(() => { throw new Error("Audio transcription failed"); });

  const durationMs = Date.now() - startTime;

  return {
    text: response.data.text,
    language: response.data.language ?? (language ?? "de"),
    confidence: undefined, // Whisper doesn't expose per-utterance confidence
    durationMs,
  };
}

/**
 * Transcribe only from an explicitly trusted recording service.
 */
export async function transcribeFromUrl(
  audioUrl: string,
  language?: SupportedLanguage
): Promise<TranscriptionResult> {
  const url = trustedUrl(audioUrl, process.env.RECORDING_ORIGIN);
  if (!process.env.OPENAI_API_KEY?.trim()) throw new Error("OPENAI_API_KEY is not set");
  const response = await axios.get<Buffer>(url, {
    ...audioRequestOptions(),
    responseType: "arraybuffer",
  }).catch(() => { throw new Error("Recording download failed"); });
  const contentType = response.headers["content-type"];
  if (typeof contentType !== "string" || !/^audio\//i.test(contentType)) {
    throw new Error("Expected an audio recording");
  }
  return transcribeAudio(response.data, language);
}

// ─────────────────────────────────────────────────────────────
// TTS: Text-to-Speech
// ─────────────────────────────────────────────────────────────

/**
 * Synthesize speech using ElevenLabs API.
 * Returns an audio buffer (MP3) that can be streamed to the caller.
 */
export async function synthesizeSpeech(
  text: string,
  options: TTSOptions
): Promise<Buffer> {
  const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
  if (!ELEVENLABS_API_KEY?.trim()) {
    throw new Error("ELEVENLABS_API_KEY is not set");
  }

  const voiceId = options.voiceId ?? ELEVENLABS_VOICE_MAP[options.language];
  if (typeof voiceId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(voiceId)) {
    throw new Error("Invalid voice ID");
  }

  const response = await axios.post(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
    {
      text,
      model_id: "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.75,
        speed: options.speed ?? 1.0,
      },
    },
    {
      ...audioRequestOptions(),
      headers: {
        "xi-api-key": ELEVENLABS_API_KEY,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      responseType: "arraybuffer",
    }
  ).catch(() => { throw new Error("Speech synthesis failed"); });

  return Buffer.from(response.data);
}

/**
 * Return a standalone TwiML Say element. Treat all content as plain text.
 */
export async function textToTwimlSay(
  text: string,
  language: SupportedLanguage
): Promise<string> {
  const langMap = {
    "de-CH": "de-DE",
    de: "de-DE",
    fr: "fr-FR",
    it: "it-IT",
  } as const;
  const response = new twilio.twiml.VoiceResponse();
  return response.say({ language: langMap[language] }, sanitizeSpeechText(text)).say.toString();
}

// ─────────────────────────────────────────────────────────────
// Utility: Detect language from text (simple heuristic)
// ─────────────────────────────────────────────────────────────

export function detectLanguage(text: string): SupportedLanguage {
  const lower = text.toLowerCase();

  // Very simple keyword detection — replace with a proper library in production
  const frenchKeywords = ["bonjour", "merci", "s'il vous plaît", "comment", "je", "vous"];
  const italianKeywords = ["ciao", "grazie", "prego", "come", "io", "lei"];

  const frScore = frenchKeywords.filter((w) => lower.includes(w)).length;
  const itScore = italianKeywords.filter((w) => lower.includes(w)).length;

  if (frScore > itScore && frScore > 0) return "fr";
  if (itScore > frScore && itScore > 0) return "it";
  return "de-CH"; // Default to Swiss German
}
