# Oni

Oni is a personal AI assistant with chat, reasoning and coding modes, document search, voice, and scheduled tasks. It supports local models through Ollama and OpenAI-compatible servers.

## Run locally

Install Node.js 24 or newer, then run:

```sh
git clone https://github.com/ch-sathya/ZORO.git
cd ZORO
npm ci
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Keep this development instance on loopback. Install `pdftotext` from Poppler for PDF text extraction. The Ollama instructions below show how to connect a local model.

For authenticated self-hosting with Docker Compose, PostgreSQL, Kokoro, Whisper, and private Tailscale HTTPS, use the [deployment runbook](deploy/README.md). It covers backup, restore, and upgrades.

## Tests and release checks

Run `npm test` for the local test suite and `npm audit --omit=dev` for dependency findings. GitHub Actions runs the PostgreSQL integration tests and Chrome checks for chat, settings, document editing, Code Studio, and mobile navigation. Run **Zoro checks** manually in the **Actions** tab for the full Compose smoke test, backup and restore verification, and container vulnerability scans. Download the **release-security-scans** artifact for per-image reports. Production rollout requires passing the high and critical vulnerability gate.

## Appearance

Oni uses a pitch-black interface on desktop and mobile. Use the Oni mask to open or collapse the sidebar. Its eyes light up on hover. **Chats → Archive** switches between current and archived conversations. Start a new chat to access quick actions below the composer.

## Where data is stored

| Data | Local development | Authenticated production |
| --- | --- | --- |
| Saved chats, profile and preferences | Browser storage | PostgreSQL, synced across signed-in sessions |
| Workspace records and document index | `data/zoro.sqlite` and `data/library.sqlite` | PostgreSQL |
| Original library uploads | The local library indexes text | Private Docker upload volume, accessible through signed-in downloads |
| Temporary chats | Tab memory | Tab memory |

Use **Profile & privacy** to export chats and profile settings. The production backup covers PostgreSQL and the upload volume. Keep model files, local data, and environment secrets outside Git.

## Ollama

On the same machine as Oni, install Ollama, start its server, and pull a model, for example:

```sh
ollama serve
# In a second terminal
ollama pull qwen3:4b
```

Select **Settings → Ollama → Find models**, choose a model ID, then save. Oni uses `http://127.0.0.1:11434/v1` by default. Set `OLLAMA_BASE_URL` if the Ollama server is reachable at a different address. Enable **Agent note tools** for models that support tool calling. Agent mode can draft plans in chat with tools turned off.

## Other OpenAI-compatible servers

For LM Studio, the default compatible endpoint is `http://127.0.0.1:1234/v1`. For llama.cpp, vLLM, or a different server, start Oni with that server’s OpenAI-compatible API base:

```sh
COMPATIBLE_BASE_URL=http://127.0.0.1:8080/v1 node server.mjs
```

Select **Settings → Compatible API** and enter a model ID or use **Find models**. The server must implement `/chat/completions`. Model discovery additionally requires `/models`. For a provider that requires authentication, set `COMPATIBLE_API_KEY`.

## Server settings

Use `ZORO_PROVIDER=openai|ollama|compatible` to choose a default provider. Set `OPENAI_MODEL`, `OLLAMA_MODEL`, or `COMPATIBLE_MODEL` to choose a default model ID. Use `OPENAI_API_KEY` or `OLLAMA_API_KEY` when needed. Oni listens only on loopback by default. Set `HOST=0.0.0.0` when running behind the authenticated Cloud preview.

Provider addresses are resolved by the Oni server. In Cloud, localhost refers to the Cloud computer. To use Ollama on your own computer, run Oni alongside it. Browser voice features depend on browser speech services and microphone permissions.

## Command center

- Say or type **Brief me for tomorrow**. Oni reads your workspace calendar, notes, and saved preferences, then saves the briefing and displays its progress in Activity. Voice sessions read the result aloud. You can also use **Read aloud** on the completed task.
- Add events or import an `.ics` snapshot in **Workspace → Calendar**. Imports use the browser's local time zone and include the first occurrence of recurring events. They do not sync with the original calendar.
- Type **Remind me in 10 minutes to check the oven** or set an exact time in **Workspace → Routines**. Daily briefings run at the chosen time in the browser's time zone. Results are available in Activity. Enable browser notifications in Routines for alerts while Oni is open. The server must be running to service reminders and routines. After a restart it processes overdue reminders and can catch up on the current day's briefing.
- In **Agent** mode, use **Plan: …** to enqueue a plan with the server-default model. Changes you make to the provider in the chat settings apply to interactive chat. Background plans use the model configured through the environment variables above.
- Task state, workspace calendar, notes, preferences, and routines live in `data/zoro.sqlite`. Set `ZORO_DATA_DIR` to keep the SQLite database elsewhere. Run one Oni process per database.
- **Code studio** opens and exports individual JavaScript files. It proposes changes through the configured chat model, shows a diff for approval, and runs standalone scripts and `console.assert` checks in a time-limited, network-blocked browser worker. Project imports and package dependencies are outside this runner.
- **Settings → Enable “Hey Oni”** requires on-device browser speech recognition and microphone access. The wake word is active while the current tab is open. Press the orb during playback to interrupt it.

## Voice and chat controls

The configured Cloud preview uses local Whisper transcription and Piper speech playback. Piper runs on the same machine as Oni and needs no voice API key. The preview includes Joe, a US-English voice from the [Piper voice collection](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/joe/medium).

For playback on a self-hosted Oni server, install Piper and download the voice and its configuration into the same directory:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements-voice.txt
mkdir -p models
curl -fL https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/joe/medium/en_US-joe-medium.onnx -o models/en_US-joe-medium.onnx
curl -fL https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/joe/medium/en_US-joe-medium.onnx.json -o models/en_US-joe-medium.onnx.json
ZORO_PIPER_PYTHON=.venv/bin/python ZORO_PIPER_MODEL=models/en_US-joe-medium.onnx ZORO_PIPER_VOICE='Piper · Joe' node server.mjs
```

For server transcription, set `ZORO_WHISPER_BIN` to the absolute path to `whisper-cli` and `ZORO_WHISPER_MODEL` to a Whisper model file. FFmpeg converts recordings before transcription. The default transcription language is English. Set `ZORO_SPEECH_LANGUAGE` to match a multilingual model and the conversation language when applicable. Microphone capture requires HTTPS or localhost and browser permission. Settings also supports audio uploads when server transcription is enabled. The browser's speech APIs remain available as a fallback. For an existing Flite deployment, `ZORO_FLITE=1` works when no Piper model is configured.

The **•••** menu on each chat offers rename, pin, Markdown export, and delete. Delete removes chat history from the current browser. Saved workspace notes and tasks have their own lifecycles. Use **Stop** to cancel model replies. Edit or retry the latest chat turn from its message controls.

With `pdftotext` installed, the attachment picker can read searchable PDFs up to 8 MB and extract text from the first 20 pages. Plain text and code files work without an extractor.

## Document library

Open **Documents** in the sidebar and upload searchable PDF, UTF-8 text, Markdown, CSV, or JSON files. Library PDFs are limited to the first 200 pages and an 8 MB upload. Text documents are limited to 1 MB. Scanned PDFs need OCR before upload. Re-uploading identical text under the same filename leaves one library entry.

Oni stores overlapping passages in `library.sqlite` under the same data directory as its workspace database. SQLite FTS5 ranks keyword matches locally. With **Docs** on, the active chat model receives up to four matching excerpts with source labels. Expand **Retrieved sources** under a reply to see the exact passages and their PDF page numbers. If the active model is remote, the retrieved excerpts are included in that model's request. Turn **Docs** off to skip retrieval for new replies.

Removing a document deletes it from the index. Source excerpts already saved with old replies remain part of their chat history.

If a local compatible model rejects a long chat, Oni retries with recent context and, when needed, samples the start and end of the latest message. Replies disclose when context was reduced. Set `COMPATIBLE_CONTEXT_CHARS` to apply a smaller budget before sending chat to a constrained local runtime. Code Studio requires its complete source when proposing edits.

## Profile and privacy

Open **Profile & privacy** from the sidebar profile or Settings. The display name, workspace label and privacy settings live in the current browser. You can turn off browser history for new chat turns, disable document retrieval, or keep workspace preferences out of model-generated chat replies. Temporary chats disappear on reload. Workspace notes, documents, and tasks are managed separately. The profile export contains profile details, privacy preferences, and saved chats.

Use **Edit** in Documents to rename a document, replace its file, or exclude it from retrieval. In Workspace, you can edit notes, calendar events, saved preferences and daily routine times. Delete a chat from its options menu and use **Undo** within 12 seconds if needed.

## Chat and interface preferences

Use the chat options menu to rename, pin, archive, restore, export or delete a conversation. The sidebar Archive button switches between active and archived history. Editing an earlier message replaces that turn and its subsequent replies. A stopped stream keeps the text already received. Compatible providers can stream ordinary chat. Agent tool calls and OpenAI Responses use the completed response.

**Settings → Preferences** controls chat font, desktop sidebar, motion, notification sound, and response instructions. Save applies the changes. Reset loads defaults into the form, and closing without saving discards edits. The response language applies to model replies. The interface language is English. Reminder permission is managed per browser. This single-owner installation has no email account or email delivery service.

The chat composer accepts one UTF-8 text file or searchable PDF by selection or drop. Open the attachment name to preview extracted text. The current provider interface sends text to the model. It does not send image pixels.

### Add a playback voice

For a Compose install, put a trusted Piper model and its matching configuration in `models/piper/`, for example `en_US-ryan-medium.onnx` and `en_US-ryan-medium.onnx.json`. Restart the app with `docker compose restart app`, refresh Oni, then open **Settings → Voice → Playback voice** and save your selection. Native installations can point `ONI_PIPER_DIR` at their model directory and configure the Piper Python runtime described above. Each pair appears as a separate voice. The preview offers Joe and Ryan. Settings has a sample player. Spoken answers play with the reply player hidden.
