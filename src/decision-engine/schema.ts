import { z } from "zod";

export const actions = [
  "continue", "escalate_to_human", "end_call", "create_ticket", "schedule_callback", "update_crm",
] as const;

// Give constrained decoders a compact grammar. Apply size and value limits locally,
// including on servers which ignore response_format or implement only JSON mode.
export const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["action", "confidence", "responseText", "reasoning", "followUpTasks"],
  properties: {
    action: { type: "string", enum: actions },
    confidence: { type: "integer" },
    responseText: { type: "string" },
    reasoning: { type: "string", enum: ["answer", "clarify", "request", "resolved", "uncertain", "safety"] },
    followUpTasks: { type: "array", items: { type: "string" } },
  },
};

export const decisionSchema = z.strictObject({
  action: z.enum(actions),
  confidence: z.number().min(0).max(100),
  responseText: z.string().trim().min(1).max(600),
  reasoning: z.string().trim().min(1).max(300),
  followUpTasks: z.array(z.string().trim().min(1).max(200)).max(4).optional(),
});
