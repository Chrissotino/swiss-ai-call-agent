export interface CallRecord {
  callId: string;
  callType: "inbound" | "outbound";
  status: "active" | "completed" | "escalated" | "failed";
  customerName?: string;
  language: string;
  startedAt: string;
  decisionCount: number;
  lastDecisionMs?: number;
}

export interface Turn {
  decision: {
    responseText: string;
    confidence: number;
    action: string;
    source: "demo" | "rule" | "model" | "fallback";
  };
  decisionMs: number;
  decisionCount: number;
  requiresHumanHandover: boolean;
  requiresSupervisorReview: boolean;
  callStatus: CallRecord["status"];
}

interface SessionDetail extends CallRecord {
  transcript: { role: "customer" | "agent"; text: string }[];
  lastDecision?: Turn["decision"];
  requiresHumanHandover: boolean;
  requiresSupervisorReview: boolean;
}

class ApiError extends Error {}

const errors: Record<number, string> = {
  400: "Bitte prüfe die Eingaben.",
  401: "Anmeldung fehlgeschlagen. Bitte prüfe dein API-Token.",
  403: "Kein Zugriff. Bitte prüfe dein API-Token.",
  404: "Diese Sitzung ist nicht mehr verfügbar.",
  409: "Die Sitzung ist bereits beendet oder noch beschäftigt.",
  429: "Zu viele Anfragen. Bitte warte kurz.",
  503: "Die API ist derzeit nicht verfügbar. Bitte prüfe die Serverkonfiguration.",
};

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Die API ist nicht erreichbar. Bitte prüfe die Verbindung.";
}

// One token per login, scoped to this closure. Closing the session cancels pending requests.
export function createApi(token: string, onClose: (message: string) => void) {
  const controller = new AbortController();

  function close(message = "") {
    if (controller.signal.aborted) return;
    controller.abort();
    onClose(message);
  }

  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await fetch(`/api/calls${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      mode: "same-origin",
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(body ? 20000 : 8000)]),
    });
    if (!response.ok) {
      const message = errors[response.status] ?? "Die Anfrage ist fehlgeschlagen.";
      if (response.status === 401 || response.status === 403) close(message);
      throw new ApiError(message);
    }
    return response.json();
  }

  return {
    close,
    list: () => request<{ calls: CallRecord[] }>(""),
    async lastTurn(id: string) {
      const detail = await request<SessionDetail>(`/${encodeURIComponent(id)}`);
      if (!detail.lastDecision || detail.lastDecisionMs == null) return;
      return {
        decision: detail.lastDecision,
        decisionMs: detail.lastDecisionMs,
        decisionCount: detail.decisionCount,
        callStatus: detail.status,
        question: detail.transcript.reverse().find((item) => item.role === "customer")?.text,
        requiresHumanHandover: detail.requiresHumanHandover,
        requiresSupervisorReview: detail.requiresSupervisorReview,
      };
    },
    start: (input: { goal: string; language: string; customerName?: string; customerPhone?: string }) =>
      request<{ callId: string }>("/start", { callType: "outbound", ...input }),
    say: (id: string, text: string) =>
      request<Turn>(`/${encodeURIComponent(id)}/utterance`, { role: "customer", text }),
    end: (id: string) => request(`/${encodeURIComponent(id)}/end`, {}),
  };
}

export type Api = ReturnType<typeof createApi>;
