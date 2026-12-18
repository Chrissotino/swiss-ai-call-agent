import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { makeDecision, shouldEscalate, requiresReview, type CallContext } from "../decision-engine/engine.js";
import { lookupCustomerInBexio } from "../integrations/bexio.js";
import { lookupCustomerInMicrosoft } from "../integrations/microsoft.js";
import { lookupCustomerInHubspot } from "../integrations/hubspot.js";

// ─────────────────────────────────────────────────────────────
// MCP Server — Swiss AI Call Agent
// ─────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "swiss-ai-call-agent",
  version: "1.0.0",
});

// ─────────────────────────────────────────────────────────────
// Tool: analyse_call
// Analyse conversation and return next decision
// ─────────────────────────────────────────────────────────────

server.tool(
  "analyse_call",
  "Analyse an ongoing call and decide the next action",
  {
    callId: z.string().trim().min(1).max(128).describe("Unique call identifier"),
    callType: z.enum(["inbound", "outbound"]).describe("Direction of the call"),
    goal: z.string().trim().min(1).max(512).describe("The objective of this call"),
    customerName: z.string().trim().max(120).optional().describe("Customer full name"),
    customerCompany: z.string().trim().max(120).optional().describe("Customer company name"),
    language: z.enum(["de", "de-CH", "fr", "it"]).default("de-CH"),
    transcript: z
      .array(
        z.object({
          role: z.enum(["agent", "customer"]),
          text: z.string().trim().min(1).max(2000),
        })
      )
      .max(64)
      .describe("Up to 64 recent messages, oldest first"),
  },
  async ({ callId, callType, goal, customerName, customerCompany, language, transcript }) => {
    const context: CallContext = {
      callId,
      callType,
      goal,
      customerData: {
        name: customerName,
        company: customerCompany,
        language,
      },
      transcript,
    };

    const start = performance.now();
    const decision = await makeDecision(context);
    const decisionMs = Math.round(performance.now() - start);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...decision,
            decisionMs,
            requiresHumanHandover: shouldEscalate(decision),
            requiresSupervisorReview: requiresReview(decision),
          }),
        },
      ],
    };
  }
);

// ─────────────────────────────────────────────────────────────
// Tool: get_customer_info
// Read from the selected CRM when configured
// ─────────────────────────────────────────────────────────────

server.tool(
  "get_customer_info",
  "Look up customer data from the CRM by phone number or email",
  {
    identifier: z.string().trim().min(1).max(254).describe("Phone number (+41...) or email address"),
    provider: z.enum(["bexio", "microsoft", "hubspot"]).default("bexio").describe("CRM provider"),
  },
  async ({ identifier, provider }) => {
    let customer;

    if (provider === "microsoft") {
      customer = await lookupCustomerInMicrosoft(identifier);
    } else if (provider === "hubspot") {
      customer = await lookupCustomerInHubspot(identifier);
    } else {
      customer = await lookupCustomerInBexio(identifier);
    }

    const response = {
      provider,
      ...customer,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(response) }],
    };
  }
);

// ─────────────────────────────────────────────────────────────
// Tool: create_ticket
// Create a support ticket after a call
// ─────────────────────────────────────────────────────────────

server.tool(
  "create_ticket",
  "Create a support ticket based on the call outcome",
  {
    callId: z.string().trim().min(1).max(128),
    summary: z.string().trim().min(1).max(2000).describe("Short summary of the issue"),
    priority: z.enum(["low", "medium", "high"]).default("medium"),
    assignTo: z.string().max(120).optional().describe("Team or agent to assign to"),
  },
  async ({ callId, summary, priority, assignTo }) => {
    // TODO: Replace with real ticketing system (Jira, ServiceNow, etc.)
    const ticket = {
      ticketId: `TKT-${Date.now()}`,
      callId,
      summary,
      priority,
      assignTo: assignTo ?? "first-level-support",
      createdAt: new Date().toISOString(),
      simulated: true,
      status: "draft",
    };

    return {
      content: [{ type: "text", text: JSON.stringify(ticket) }],
    };
  }
);

// ─────────────────────────────────────────────────────────────
// Tool: schedule_callback
// Schedule a callback appointment
// ─────────────────────────────────────────────────────────────

server.tool(
  "schedule_callback",
  "Preview a callback for a customer (simulation, no calendar write)",
  {
    customerName: z.string().trim().max(120),
    phoneNumber: z.string().max(64).describe("Swiss phone number (+41...)"),
    preferredTime: z.string().max(64).describe("ISO datetime string for preferred callback time"),
    notes: z.string().max(2000).optional(),
  },
  async ({ customerName, phoneNumber, preferredTime, notes }) => {
    // TODO: Integrate with calendar (Google Calendar, Outlook via Graph API)
    const callback = {
      id: `CB-${Date.now()}`,
      customerName,
      phoneNumber,
      scheduledAt: preferredTime,
      notes: notes ?? "",
      simulated: true,
      status: "draft",
    };

    return {
      content: [{ type: "text", text: JSON.stringify(callback) }],
    };
  }
);

// ─────────────────────────────────────────────────────────────
// Start server
// ─────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[MCP] Swiss AI Call Agent server running on stdio");
}

main().catch((err) => {
  console.error("[MCP] Fatal error:", err);
  process.exit(1);
});
