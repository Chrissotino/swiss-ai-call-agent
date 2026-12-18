# Swiss AI Call Agent im Betrieb

[Zur Übersicht](../README.md) · [Konfiguration](../.env.example) · [Modelladapter](../src/decision-engine/providers.ts)

## Konfiguration

`npm run setup` erzeugt einmalig eine lokale `.env` mit `AI_PROVIDER=demo` und einem zufälligen, 256 Bit starken `API_TOKEN`. Gib das Token nur berechtigten Personen. Es erlaubt Zugriff auf alle Sitzungen. Eine Person mit Zugriff auf den API-Server kann es über die Umgebung ersetzen. Starte die betroffenen Prozesse nach Änderungen neu.

Bei einem Upgrade bleibt die vorhandene `.env` erhalten. Erzeuge bei Bedarf ein Token lokal mit `openssl rand -hex 32` und trage es in `API_TOKEN` ein. Die Anwendung liest kein JWT. Ohne `AI_PROVIDER` bleibt Anthropic die Voreinstellung für bestehende Installationen. Ersetze alte Platzhalter und entferne unbenutzte Schlüssel.

| Einstellung | Wirkung |
| --- | --- |
| `API_HOST`, `API_PORT` | Node-API lokal auf `127.0.0.1:3001`. Der Vite-Proxy erwartet diesen Port. |
| `AI_TIMEOUT_MS` | Ganzzahl von 100 bis 10’000. Standard 3’500. Umfasst Verbindung und Empfang der Antwort. |
| `AI_RESPONSE_FORMAT` | `json_schema` aktiviert strukturierte Ausgaben. Mit `json_object` senden OpenAI und kompatible Server Anfragen im JSON-Modus. Bei Claude entfällt dann das Schema und der Prompt fordert JSON an. |
| `AI_BASE_URL` | Nur für `compatible`. HTTPS ohne Zugangsdaten, Query oder Fragment. HTTP ist auf `localhost`, `127.0.0.1` und `[::1]` begrenzt. |
| `AI_API_KEY` | Optionaler Bearer-Schlüssel für `compatible`. Cloud-Schlüssel werden dafür nie automatisch übernommen. |

Wähle nur vertrauenswürdige Modellserver. Das Modell sieht Gesprächsziel, Sprache, Richtung und einen Ausschnitt des Dialogs. Die Filter für Telefonnummern und E-Mail-Adressen können Angaben übersehen. Gesprächsprotokolle in der API enthalten weiterhin den Originaltext. Ein lokales Modell hat keinen Einfluss auf Daten, die Twilio, CRM oder separate Sprachanbieter verarbeiten.

## Docker

Im Projektverzeichnis kannst du die beiden Dienste gemeinsam starten.

```bash
npm run setup
docker compose up --build -d --wait
docker compose ps
```

Das [Dashboard](http://localhost:3000) spricht über den Pfad `/api/` mit der [API](http://127.0.0.1:3001/health). Beide Ports sind standardmässig nur lokal erreichbar. Nginx leitet Anfragen intern weiter. Provider-Schlüssel sind kein Bestandteil des Frontend-Builds. Mit `docker compose down` beendest du die Dienste und verlierst die Sitzungen im Arbeitsspeicher.

Die Loopback-Adresse eines Containers bezeichnet den Container selbst. Für Ollama auf dem Host ist der direkte Node-Start aus der [README](../README.md#schnellstart) am einfachsten. Nutze bei einem separaten Host einen vertrauenswürdigen HTTPS-Endpunkt.

MCP läuft als eigener stdio-Prozess mit `docker compose run --rm -T mcp-server`. Das optionale Profil `storage` enthält Postgres und Redis. Setze vor dessen Start `DB_PASSWORD`. Die API nutzt diese Dienste bisher nicht zur Speicherung.

## HTTP-API

`GET /health` meldet die Erreichbarkeit des Prozesses. Es prüft keine Anbieterzugänge. Sende für alle `/calls`-Routen `Authorization: Bearer <API_TOKEN>` und für Anfragen mit JSON einen passenden Content-Type.

| Methode und Pfad | Funktion |
| --- | --- |
| `POST /calls/start` | Erstellt eine Sitzung. Pflichtfeld `goal` mit 1–512 Zeichen. Optional `callType`, `customerName`, `customerPhone`, `language` mit `de-CH`, `de`, `fr` oder `it`. |
| `POST /calls/:callId/utterance` | Bei `role: customer` erzeugt die API eine Entscheidung und speichert beide Seiten. Bei `role: agent` ergänzt sie nur den Verlauf. Das Feld `text` erlaubt 1–2’000 Zeichen. |
| `GET /calls` | Listet alle gespeicherten Sitzungen mit Status, Entscheidungsanzahl und letzter Laufzeit auf. |
| `GET /calls/:callId` | Liefert den Verlauf sowie, falls vorhanden, die letzte Entscheidung und die Prüffelder. |
| `POST /calls/:callId/end` | Beendet eine aktive Testsitzung. Twilio-Sitzungen sind über REST schreibgeschützt. |

Das folgende Beispiel benutzt Node.js 24 und liest das Token aus der lokalen `.env`. Es sendet zwei Nachrichten und wählt keine Telefonnummer.

```bash
node --env-file=.env --input-type=module <<'JS'
const url = 'http://127.0.0.1:3001/calls'
async function post(path, body) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + process.env.API_TOKEN,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}
const { callId } = await post('/start', { goal: 'Liefertermin ändern', language: 'de-CH' })
for (const text of ['Grüezi!', 'Ich möchte mit einem Menschen sprechen.']) {
  const turn = await post('/' + callId + '/utterance', { role: 'customer', text })
  console.log(turn.decision.source, turn.decisionMs, turn.callStatus)
  if (turn.callStatus !== 'active') break
}
JS
```

Der Server hält maximal 250 Sitzungen mit je 64 Nachrichten. 30 Minuten nach der letzten Änderung entfernt er die Sitzung. Nach einem Neustart ist der Speicher leer. Für einen Betrieb mit mehreren Instanzen braucht es einen gemeinsamen Speicher und eine koordinierte Sperre pro Sitzung.

| Code | Prüfen |
| --- | --- |
| 400 / 413 | Eingabefelder, Längen und JSON-Grösse bis 16 KiB. |
| 401 / 403 | Bearer-Token, schreibgeschützte Telefoniesitzung oder Twilio-Signatur. |
| 409 | Eine Entscheidung läuft bereits oder die Sitzung ist beendet. |
| 503 | Fehlende Zugangsdaten, ungültige öffentliche URL oder volle Sitzungsliste. |

## Entscheidung und Eskalation

`decision.source` unterscheidet die feste Demoantwort (`demo`), eine lokale Übergaberegel (`rule`), eine Modellentscheidung (`model`) und den Sicherheitsfall (`fallback`). Ein Modellfehler liefert eine reguläre Antwort mit Eskalation. Beachte deshalb neben dem HTTP-Status auch `requiresHumanHandover` und `callStatus`.

- Unter 70 oder bei `escalate_to_human` ersetzt ein fester Hinweis den Modelltext. Dasselbe gilt bei einer fehlerhaften oder verspäteten Antwort. Der Status wird `escalated`.
- Ab 70 und unter 90 markiert `requiresSupervisorReview` die Antwort zur Prüfung. Konfidenz ist eine Selbsteinschätzung des Modells. Prüfpflichtige Antworten können trotzdem gesprochen werden.
- `create_ticket`, `schedule_callback` und `update_crm` erfordern immer Prüfung. Die API führt die vorgeschlagene Aktion nicht aus. `end_call` beendet eine Sitzung.

Teste das Verhalten mit synthetischen Dialogen vor dem Einsatz. Betreibe öffentlich zugängliche Installationen hinter TLS mit Zugriffskontrolle, Anfragelimits und einem geprüften Löschkonzept. Kläre Einwilligung, Auftragsbearbeitung und Datenstandorte für die gewählten Anbieter. Das gemeinsame Token bietet keine Benutzerrollen oder Mandantentrennung.

## Twilio

1. Leite die Pfade `/webhooks/twilio/` über einen öffentlichen HTTPS-Endpunkt an die API weiter. Erhalte den vollständigen Pfad und die Query. Das Dashboard braucht dafür keinen öffentlichen Zugang.
2. Setze `API_BASE_URL` auf den öffentlichen Ursprung, beispielsweise `https://anrufe.example.ch`, und `TWILIO_AUTH_TOKEN` auf das Auth-Token des Twilio-Kontos. Starte die API neu.
3. Konfiguriere für eingehende Anrufe `POST https://anrufe.example.ch/webhooks/twilio/inbound`. Twilio erhält die Folgeadresse mit einer neuen Kennung über das jeweilige `Gather`. Trage die Speech-URL nicht von Hand ein.

Der Server verifiziert [die Signatur](https://www.twilio.com/docs/usage/security#validating-requests) anhand der öffentlichen URL und der Formularfelder. Er verbraucht die Kennung vor dem Modellaufruf. Ein wiederholter Gesprächsschritt löst keine zweite Entscheidung aus.

Spracherkennung und Ausgabe nutzen Twilio mit `de-DE`, der Modellkontext `de-CH`. Die Begrüssung weist auf den KI-Assistenten hin. Bei Stille, Eskalation oder Gesprächsende folgt `Hangup`. Ein vorzeitiges Auflegen kann bis zum Ablauf der Sitzung als aktiv erscheinen. Der separate [Outbound-Adapter](../src/telephony/index.ts) ist kein vollständiger ausgehender Gesprächsablauf. Die Standardrouten `/webhooks/twilio/outbound` und `/webhooks/twilio/status` fehlen.

## MCP und Sprachadapter

Starte nach dem Build `node dist/mcp-server/index.js` aus dem Projektverzeichnis als stdio-Server deines vertrauenswürdigen MCP-Clients. Die HTTP-API und MCP nutzen dieselbe Entscheidungslogik und laufen als eigenständige Prozesse.

| MCP-Werkzeug | Verhalten |
| --- | --- |
| `analyse_call` | Prüft maximal 64 mitgelieferte Nachrichten und gibt eine Entscheidung samt Dauer zurück. |
| `get_customer_info` | Liest Kontakte über Bexio, Microsoft Graph oder HubSpot mit `BEXIO_API_KEY`, `MS_GRAPH_TOKEN` oder `HUBSPOT_ACCESS_TOKEN`. Ohne Schlüssel bleibt die jeweilige Suche lokal und liefert `found: false`. |
| `create_ticket`, `schedule_callback` | Erzeugen simulierte Entwürfe mit `simulated: true`. |

[Whisper und ElevenLabs](../src/voice-layer/index.ts) sind separate Hilfsfunktionen. `transcribeFromUrl` nimmt nur Audio bis 10 MiB von der exakt konfigurierten HTTPS-Quelle `RECORDING_ORIGIN` ohne Weiterleitung an und sendet es mit `OPENAI_API_KEY` zur Transkription. Der Twilio-Ablauf verwendet diese Funktionen nicht.

## Messung

`decisionMs` und der Header `Server-Timing` messen die Entscheidung auf dem Server. Vergleiche Anbieter mit derselben Eingabe und demselben Zeitlimit. Trenne Kaltstarts von Messungen bei geladenem Modell. Ein identischer Prompt kann vom Cache des Anbieters profitieren. Für die Zeit bis zur hörbaren Antwort braucht es zusätzlich Messungen über den Telefonkanal.

Für den Test in der README lief llama.cpp mit einem Slot und vier Threads. Das Modell war bereits geladen. Mit einer lokal verfügbaren Modelldatei kannst du denselben Aufbau verwenden.

```bash
llama-server -m qwen2.5-0.5b-instruct-q4_k_m.gguf --alias qwen2.5-0.5b-instruct \
  --host 127.0.0.1 --port 18188 -t 4 -c 4096 --parallel 1 --seed 42 --temp 0
```

Im zweiten Terminal im Projektverzeichnis folgt der Benchmark.

```bash
AI_PROVIDER=compatible AI_MODEL=qwen2.5-0.5b-instruct \
AI_BASE_URL=http://127.0.0.1:18188/v1 AI_RESPONSE_FORMAT=json_schema \
AI_API_KEY='' AI_TIMEOUT_MS=10000 npm run benchmark -- 10
```

Der Benchmark berechnet die Perzentile aus erfolgreich validierten Entscheidungen und stoppt beim ersten Fehler mit einem Fehlercode. Prüfe immer `successful` und `requested`. Bei zehn Wiederholungen entspricht das 95. Perzentil dem höchsten Messwert.
