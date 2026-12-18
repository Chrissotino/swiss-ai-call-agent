![Swiss AI Call Agent – Telefonassistenz für die Schweiz](docs/header.svg)

<p align="center">
  <a href="#schnellstart">Schnellstart</a> ·
  <a href="#modelle">Modelle</a> ·
  <a href="#latenz">Latenz</a> ·
  <a href="#sicherheit">Sicherheit</a> ·
  <a href="docs/betrieb.md">API, Twilio und MCP</a>
</p>

**Swiss AI Call Agent** ist ein Prototyp für mehrsprachige Telefongespräche. Teste einen Dialog im Browser oder nimm über Twilio einen Anruf entgegen. Für jede Aussage siehst du die Antwort, die Entscheidungszeit und ob ein Mensch übernehmen sollte.

> **Gleich ausprobieren**
>
> Die Offline-Demo braucht weder einen KI-Schlüssel noch eine Telefonnummer. Sie antwortet mit festen Texten. Eine Testsitzung im Dashboard wählt keine Nummer.

## Schnellstart

Du brauchst [Node.js](https://nodejs.org/) mit npm. Getestet mit Node.js 24.

```bash
git clone https://github.com/Chrissotino/swiss-ai-call-agent.git
cd swiss-ai-call-agent
npm ci
npm --prefix dashboard ci
npm run setup
npm run build
npm run api:start
```

Starte in einem zweiten Terminal im Projektverzeichnis das Dashboard.

```bash
npm run dashboard:start
```

1. Öffne [localhost:3000](http://localhost:3000) und melde dich mit dem Wert von `API_TOKEN` aus der lokalen Datei `.env` an.
2. Erstelle eine Sitzung mit dem Ziel **Liefertermin ändern** und sende „Grüezi, ich habe eine Frage.“
3. Sende „Ich möchte mit einem Menschen sprechen.“ Der Status wechselt auf **Übergabe nötig**. Diese Regel funktioniert lokal ohne Modellaufruf.

`npm run setup` erzeugt ein zufälliges Token und belässt vorhandene Dateien unverändert. Bei einem Upgrade übernimm die neuen Einstellungen aus [`.env.example`](.env.example). Für Docker gibt es eine [separate Startanleitung](docs/betrieb.md#docker).

![Dashboard mit simulierten Sitzungen, Antwortquelle und Entscheidungszeit](docs/dashboard.png)

*Die Zeiten im Screenshot stammen aus der Offline-Demo.*

## Modelle

Wähle in `.env` genau einen Anbieter und starte die API danach neu. Für eigene Modellnamen setzt du `AI_MODEL`. Beim Wechsel des Anbieters lösche einen alten Modellnamen oder passe ihn an.

| `AI_PROVIDER` | Standard oder Beispiel | Was du benötigst |
| --- | --- | --- |
| `demo` | Feste Antworten auf Deutsch, Französisch und Italienisch | Keine Zugangsdaten |
| `anthropic` | [Claude Haiku 4.5](https://platform.claude.com/docs/en/models/overview) · `claude-haiku-4-5` | `ANTHROPIC_API_KEY` |
| `openai` | [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) · `gpt-6-luna` | `OPENAI_API_KEY` |
| `compatible` | [Ollama](https://docs.ollama.com/api/openai-compatibility) oder [llama.cpp](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) | `AI_BASE_URL`, `AI_MODEL`, optional `AI_API_KEY` |

### Ein lokales Modell anschliessen

Wenn Ollama auf demselben Rechner wie die Node-API läuft, lade zum Beispiel mit `ollama pull qwen2.5:3b` ein Modell. Passe die vorhandenen Zeilen in `.env` an.

```dotenv
AI_PROVIDER=compatible
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=qwen2.5:3b
AI_TIMEOUT_MS=6000
AI_RESPONSE_FORMAT=json_schema
```

Die API ergänzt `/chat/completions`. Der Server muss strukturierte Ausgaben unterstützen. Wenn er nur den einfachen JSON-Modus beherrscht, setze `AI_RESPONSE_FORMAT=json_object`. Die Anwendung validiert jede Antwort selbst. Bei einem Fehler geht der Gesprächsinhalt an keinen weiteren Anbieter.

## Latenz

- Twilio erkennt das Ende der Aussage mit [`speechTimeout="auto"`](https://www.twilio.com/docs/voice/twiml/gather#speechtimeout). Bei längeren Sprechpausen kann das zu früh sein.
- Ein Modellaufruf enthält höchstens zwölf aktuelle Nachrichten mit zusammen 6’000 Zeichen Eingabetext. Die Antwort hat ein Budget von 384 Tokens.
- Nach standardmässig 3’500 ms bricht die API den Modellaufruf ab. Sie wiederholt ihn während des Gesprächs nicht. Das Dashboard zeigt die Dauer und die Quelle der Antwort an.

```bash
npm run benchmark -- 10
```

Der Benchmark sendet dieselbe synthetische Anfrage zehnmal nacheinander an den konfigurierten Anbieter. Bei Cloud-Modellen können Kosten entstehen. Er misst die Zeit bis zur geprüften Entscheidung. Telefonnetz, Spracherkennung und Sprachausgabe sind in dieser Messung nicht enthalten.

**Beispiel aus einem lokalen Test** mit [Qwen 2.5 0.5B Instruct](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF), Q4_K_M, llama.cpp, vier CPU-Kernen und bereits geladenem Modell.

| Antworten im erwarteten Format | Median | 95. Perzentil | Zeitlimit |
| ---: | ---: | ---: | ---: |
| 10 von 10 | 2,16 s | 4,15 s | 10 s |

Der Test prüft das Antwortformat. In freien Dialogen gab dieses kleine Modell auch unpassende Antworten. Prüfe die Qualität mit typischen Anrufen und Dialekten, bevor du ein Modell auswählst. [Messaufbau und Grenzen](docs/betrieb.md#messung)

## Sicherheit

| Schutz | Verhalten |
| --- | --- |
| Zugriff | Alle `/calls`-Routen verlangen ein Bearer-Token. Das Dashboard behält es nur im Arbeitsspeicher. |
| Telefonie | Signaturprüfung anhand der festgelegten HTTPS-Adresse, einmalige Kennung pro Gesprächsschritt und XML-Escaping für gesprochene Texte. |
| Daten | Die Modellanfrage lässt Stammdaten und Gesprächs-ID weg. Ein Filter maskiert gängige E-Mail-Adressen und Schweizer Telefonnummern im Freitext. Andere persönliche Angaben können enthalten bleiben. |
| Entscheidungen | Ungültige Antworten, Zeitüberschreitungen und Konfidenz unter 70 führen zur Eskalation. Änderungen an CRM, Tickets oder Terminen bleiben prüfpflichtige Vorschläge. |

**Grenzen des Prototyps** · Die Sitzungen liegen im Arbeitsspeicher einer Instanz. Eine Eskalation markiert den Fall und beendet den Twilio-Anruf nach einem Hinweis. Eine Telefonweiterleitung, eine dauerhafte Warteschlange und automatische Buchungen fehlen. Die Wahl eines lokalen Modells allein garantiert weder Schweizer Datenhaltung noch DSG-Konformität.

## Weiterentwickeln

```bash
npm test
npm --prefix dashboard run build
```

Die Tests verwenden Testdaten, lokale Server und simulierte Anbieter. Sie lösen keine Anrufe aus. Die [Betriebsanleitung](docs/betrieb.md) beschreibt HTTP-Routen, Twilio-Webhooks, MCP-Werkzeuge und den Umgang mit Zugangsdaten.

[Chris](https://github.com/Chrissotino) · [LinkedIn](https://linkedin.com/in/Chrissotino) · [MIT-Lizenz](LICENSE)
