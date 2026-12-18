import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight, AudioLines, Check, ChevronRight, Headphones, LogOut, MessageSquareText,
  Plus, RefreshCw, Send, ShieldCheck, Timer,
} from "lucide-react";
import { createApi, errorMessage, type Api, type CallRecord, type Turn } from "./api";

interface Session {
  api: Api;
  initialCalls: CallRecord[];
}

const statuses = {
  active: { label: "Aktiv", color: "text-emerald-300" },
  completed: { label: "Beendet", color: "text-sky-300" },
  escalated: { label: "Übergabe nötig", color: "text-amber-300" },
  failed: { label: "Fehler", color: "text-red-300" },
};
const languages = { "de-CH": "Schweizerdeutsch", de: "Deutsch", fr: "Français", it: "Italiano" };
const sources = {
  demo: "Offline-Demo",
  rule: "Lokale Regel",
  model: "KI-Modell",
  fallback: "Keine gültige Modellantwort",
};
const actions: Record<string, string> = {
  continue: "Fortsetzen",
  escalate_to_human: "Übergabe nötig",
  end_call: "Beenden",
  create_ticket: "Ticket vorschlagen",
  schedule_callback: "Rückruf vorschlagen",
  update_crm: "CRM-Änderung vorschlagen",
};
const duration = (ms: number) => ms < 1 ? "< 1 ms" : `${ms} ms`;

export default function App() {
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = event.currentTarget.querySelector("input")!;
    const api = createApi(input.value.trim(), (message) => {
      setSession(undefined);
      setError(message);
    });
    input.value = "";
    setError("");
    setBusy(true);
    try {
      const { calls } = await api.list();
      setSession({ api, initialCalls: calls });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="border-b border-white/10">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-8">
          <div className="flex items-center gap-3 font-semibold">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-red-600">
              <Plus size={24} strokeWidth={5} strokeLinecap="butt" />
            </span>
            Swiss AI Call Agent
          </div>
          {session && (
            <button className="secondary" onClick={() => session.api.close()}>
              <LogOut size={16} /> Abmelden
            </button>
          )}
        </div>
      </header>
      {session ? <Dashboard {...session} /> : (
        <main className="mx-auto max-w-md px-4 py-16 sm:py-28">
          <form className="panel space-y-6 p-6 sm:p-8" onSubmit={login} autoComplete="off">
            <div className="flex items-center gap-3 text-sm font-medium text-red-300">
              <AudioLines size={26} /> Dashboard
            </div>
            <div>
              <h1 className="mb-2 text-2xl font-semibold tracking-tight">Sitzungen verwalten</h1>
              <p className="muted">Beobachte laufende Gespräche und teste die Antworten des Agenten per Text.</p>
            </div>
            <label>
              API-Token
              <input type="password" required autoComplete="off" disabled={busy} placeholder="API_TOKEN vom Server" />
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary w-full" disabled={busy}>
              {busy ? "Verbinde …" : "Anmelden"} <ArrowRight size={16} />
            </button>
            <p className="flex gap-2 text-xs leading-5 text-slate-400">
              <ShieldCheck className="shrink-0" size={17} />
              Das Dashboard behält das Token nur bis zum Abmelden oder Neuladen im Arbeitsspeicher.
            </p>
          </form>
        </main>
      )}
    </>
  );
}

function Dashboard({ api, initialCalls }: Session) {
  const [calls, setCalls] = useState(initialCalls);
  const [updated, setUpdated] = useState(new Date());
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const selected = calls.find((call) => call.callId === selectedId);

  const refresh = useCallback(async () => {
    // A poll started before a new turn must not overwrite the newer list.
    const current = ++sequence.current;
    setRefreshing(true);
    try {
      const result = await api.list();
      if (current !== sequence.current) return;
      setCalls(result.calls);
      setUpdated(new Date());
      setError("");
    } catch (err) {
      if (current === sequence.current) setError(errorMessage(err));
    } finally {
      if (current === sequence.current) setRefreshing(false);
    }
  }, [api]);

  useEffect(() => {
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  function select(id: string) {
    setSelectedId(id);
    panel.current?.focus();
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Sitzungen</h1>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          Stand {updated.toLocaleTimeString("de-CH")}
          <button className="secondary" aria-label="Aktualisieren" disabled={refreshing} onClick={refresh}>
            <RefreshCw size={16} className={refreshing ? "motion-safe:animate-spin" : ""} />
          </button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="panel grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
        {Object.entries(statuses).map(([status, { label, color }]) => (
          <div key={status}>
            <div className={`flex items-center gap-2 text-sm font-medium ${color}`}>
              <span className="h-2 w-2 rounded-full bg-current" /> {label}
            </div>
            <div className="mt-1 text-3xl font-semibold tabular-nums">
              {calls.filter((call) => call.status === status).length}
            </div>
          </div>
        ))}
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_25rem]">
        <section className="panel order-last min-w-0 overflow-hidden lg:order-first">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 p-5">
            <h2>Alle Sitzungen ({calls.length})</h2>
            <button className="secondary" onClick={() => select("")}><Plus size={16} /> Neue Sitzung</button>
          </div>
          {!calls.length ? (
            <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
              <Headphones className="text-slate-500" size={32} />
              <p className="muted">Hier erscheinen neue Sitzungen und eingehende Anrufe.</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-x-5 gap-y-1 px-5 pt-4 text-xs text-slate-400">
                {Object.keys(languages).map((lang) => (
                  <span key={lang}>{lang} · {calls.filter((call) => call.language === lang).length}</span>
                ))}
              </div>
              <ul className="mt-3 max-h-[32rem] divide-y divide-white/5 overflow-y-auto">
                {[...calls].reverse().map((call) => (
                  <li key={call.callId}>
                    <button
                      className="flex w-full items-center gap-3 border-l-2 border-transparent px-5 py-4 text-left focus-visible:-outline-offset-2 hover:bg-white/5 aria-pressed:border-red-400 aria-pressed:bg-white/10"
                      aria-pressed={call.callId === selectedId} onClick={() => select(call.callId)}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{call.customerName || call.callId.slice(0, 8)}</p>
                        <p className="muted text-xs">
                          {call.callType === "inbound" ? "Eingehend" : "Ausgehend"} · {call.language}
                          {" · "}{new Date(call.startedAt).toLocaleTimeString("de-CH")}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={statuses[call.status].color}>{statuses[call.status].label}</p>
                        {call.lastDecisionMs != null && (
                          <p className="muted text-xs">Entscheid · {duration(call.lastDecisionMs)}</p>
                        )}
                      </div>
                      <ChevronRight size={14} className="text-slate-400" />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <section ref={panel} className="panel min-w-0 scroll-mt-4 p-5 focus:outline-none" tabIndex={-1}>
          {selected
            ? <Conversation key={selected.callId} api={api} call={selected} refresh={refresh} />
            : <NewSession api={api} onStarted={(id) => { select(id); refresh(); }} />}
        </section>
      </div>
    </main>
  );
}

function NewSession({ api, onStarted }: { api: Api; onStarted: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    setBusy(true);
    setError("");
    try {
      const { callId } = await api.start({
        goal: field("goal"),
        language: field("language"),
        customerPhone: field("customerPhone") || undefined,
        customerName: field("customerName") || undefined,
      });
      onStarted(callId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={start} autoComplete="off">
      <h2><MessageSquareText size={18} /> Neue Testsitzung</h2>
      <p className="muted">Teste den Dialog mit Beispieldaten. Es wird keine Telefonnummer gewählt.</p>
      <label>
        Gesprächsziel
        <input name="goal" required maxLength={512} placeholder="z. B. einen Termin vereinbaren" />
      </label>
      <label>
        Sprache
        <select name="language">
          {Object.entries(languages).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
      <details>
        <summary className="cursor-pointer text-slate-300">Kontaktdaten (optional)</summary>
        <label className="mt-4">Name<input name="customerName" maxLength={120} /></label>
        <label className="mt-4">Telefon<input type="tel" name="customerPhone" maxLength={64} /></label>
      </details>
      {error && <p role="alert">{error}</p>}
      <button disabled={busy} className="primary w-full">{busy ? "Erstelle …" : "Sitzung erstellen"} <ArrowRight size={16} /></button>
    </form>
  );
}

function Conversation({ api, call, refresh }: { api: Api; call: CallRecord; refresh: () => void }) {
  const [turn, setTurn] = useState<Turn & { question?: string }>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = call.status === "active" ? turn?.callStatus ?? call.status : call.status;

  // Fetch details only for a selected session with a newer decision on the server.
  useEffect(() => {
    if (call.decisionCount <= (turn?.decisionCount ?? 0)) return;
    let current = true;
    api.lastTurn(call.callId)
      .then((latest) => { if (current) setTurn(latest); })
      .catch((err) => { if (current) setError(errorMessage(err)); });
    return () => { current = false; };
  }, [api, call.callId, call.decisionCount, turn?.decisionCount]);

  async function submit(end = false) {
    setBusy(true);
    setError("");
    try {
      if (end) {
        await api.end(call.callId);
      } else {
        const result = await api.say(call.callId, text.trim());
        setTurn({ ...result, question: text.trim() });
        setText("");
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      refresh();
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2><AudioLines size={18} /> Sitzung · {call.language}</h2>
        <p className={statuses[status].color}>{statuses[status].label}</p>
      </div>
      <p className="muted truncate" title={call.callId}>{call.customerName || call.callId}</p>
      <div aria-live="polite">
        {turn && (
          <div className="space-y-3">
            {turn.question && <p className="ml-auto w-fit max-w-[90%] break-words rounded-xl rounded-br-sm bg-slate-700 px-4 py-3">
              {turn.question}
            </p>}
            <div className="space-y-3 rounded-xl rounded-tl-sm bg-slate-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className={turn.decision.source === "fallback" ? "text-amber-300" : "text-sky-300"}>
                  {sources[turn.decision.source]}
                </span>
                <span className="muted flex items-center gap-1"><Timer size={14} /> {duration(turn.decisionMs)}</span>
              </div>
              <p className="break-words leading-relaxed">{turn.decision.responseText}</p>
              <p className="muted break-words text-xs">{actions[turn.decision.action]} · {turn.decision.confidence} % Konfidenz</p>
              {turn.requiresSupervisorReview && <p className="text-amber-300">Prüfung erforderlich</p>}
            </div>
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {status === "active" && (/^CA[0-9a-f]{32}$/i.test(call.callId) ? (
        <p className="muted">Twilio-Anruf · nur Ansicht</p>
      ) : (
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <label>
            Nachricht der Kundschaft
            <textarea required maxLength={2000} rows={3} value={text} disabled={busy}
              onChange={(event) => setText(event.target.value)} placeholder="Wann haben Sie geöffnet?" />
          </label>
          <button className="primary w-full" disabled={!text.trim() || busy}>
            {busy ? "Bitte warten …" : "Nachricht senden"} <Send size={16} />
          </button>
          <button type="button" className="secondary w-full" disabled={busy} onClick={() => submit(true)}>
            <Check size={16} /> Sitzung beenden
          </button>
        </form>
      ))}
    </div>
  );
}
