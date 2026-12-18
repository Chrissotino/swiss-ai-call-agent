import { z } from "zod";
import {
  type CallContext, type Decision, requiresReview, shouldEscalate,
} from "../decision-engine/engine.js";

export const startSchema = z.object({
  callType: z.enum(["inbound", "outbound"]).default("outbound"),
  goal: z.string().trim().min(1).max(512),
  customerName: z.string().trim().max(120).optional(),
  customerPhone: z.string().trim().max(64).optional(),
  language: z.enum(["de", "de-CH", "fr", "it"]).default("de-CH"),
}).strict();

export const speechText = z.string().trim().min(1).max(2000);
export const utteranceSchema = z.object({
  role: z.enum(["agent", "customer"]),
  text: speechText,
}).strict();

type Start = z.infer<typeof startSchema>;
type Message = z.infer<typeof utteranceSchema> & { timestamp: string };
export type Decide = (context: CallContext) => Promise<Decision>;

interface CallRecord extends Start {
  callId: string;
  status: "active" | "completed" | "escalated" | "failed";
  transcript: Message[];
  startedAt: string;
  endedAt?: string;
  decisionCount: number;
  lastDecision?: Decision;
  lastDecisionMs?: number;
}

const MAX_MESSAGES = 64;
const IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 250;
const now = () => new Date().toISOString();

function routing(decision: Decision) {
  return {
    requiresHumanHandover: shouldEscalate(decision),
    requiresSupervisorReview: requiresReview(decision),
  };
}

// Keep lock and timer outside the serializable call record.
class Session {
  readonly call: CallRecord;
  twilioTurn?: string;
  private readonly expiry: NodeJS.Timeout;
  private busy = false;

  constructor(callId: string, input: Start, expire: () => void) {
    this.call = { ...input, callId, status: "active", transcript: [], decisionCount: 0, startedAt: now() };
    this.expiry = setTimeout(expire, IDLE_MS).unref();
  }

  get available() {
    return !this.busy && this.call.status === "active";
  }

  get details() {
    const { lastDecision } = this.call;
    return lastDecision ? { ...this.call, ...routing(lastDecision) } : this.call;
  }

  finish(status: "completed" | "escalated" | "failed") {
    this.call.status = status;
    this.call.endedAt = now();
    this.expiry.refresh();
  }

  recordAgent(text: string) {
    const last = this.call.transcript.at(-1);
    if (last?.role === "agent" && last.text === text) return;
    this.call.transcript.push({ role: "agent", text, timestamp: now() });
    this.call.transcript = this.call.transcript.slice(-MAX_MESSAGES);
    this.expiry.refresh();
  }

  // REST and Twilio share a single in-flight decision per session. Commit
  // both sides only once the decision succeeds, so a retry has clean context.
  async respond(text: string, decide: Decide) {
    const call = this.call;
    this.busy = true;
    this.expiry.refresh();
    try {
      const customer: Message = { role: "customer", text, timestamp: now() };
      const context: CallContext = {
        callId: call.callId,
        callType: call.callType,
        goal: call.goal,
        customerData: { language: call.language, name: call.customerName },
        transcript: [...call.transcript, customer].map(({ role, text }) => ({ role, text })),
      };
      const start = performance.now();
      const decision = await decide(context);
      const decisionMs = Math.round(performance.now() - start);
      const flags = routing(decision);

      call.transcript.push(customer);
      this.recordAgent(decision.responseText);
      call.decisionCount++;
      call.lastDecision = decision;
      call.lastDecisionMs = decisionMs;
      if (flags.requiresHumanHandover) this.finish("escalated");
      else if (decision.action === "end_call") this.finish("completed");

      return { callId: call.callId, decision, decisionMs, decisionCount: call.decisionCount, ...flags, callStatus: call.status };
    } finally {
      this.busy = false;
    }
  }
}

export class CallRegistry {
  private readonly sessions = new Map<string, Session>();

  start(callId: string, input: Start) {
    if (this.sessions.size >= MAX_SESSIONS || this.sessions.has(callId)) return false;
    this.sessions.set(callId, new Session(callId, input, () => this.sessions.delete(callId)));
    return true;
  }

  get(id: string) {
    return this.sessions.get(id);
  }

  list() {
    return Array.from(this.sessions.values(), ({ call }) => {
      const { callId, callType, status, customerName, language, startedAt, decisionCount, lastDecisionMs } = call;
      return { callId, callType, status, customerName, language, startedAt, decisionCount, lastDecisionMs };
    });
  }
}
