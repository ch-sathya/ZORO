# Zoro

Start with Node.js 22.13 or newer. No npm dependencies are required.

```sh
node server.mjs
```

Open http://127.0.0.1:3000. Settings keeps separate model profiles per provider for the current tab.


For private production hosting with PostgreSQL, Docker Compose, locally run speech and model services, see [Self-host Zoro](deploy/README.md).

## Appearance

Zoro uses a pitch-black interface with transparent glass surfaces. Use the arrows below the launcher, or the left and right arrow keys when the launcher is focused, to browse quick actions.

## Where data is stored

- **Browser storage:** Saved chats, profile, privacy preferences, and the Code Studio draft belong to the current browser and site. Use **Profile & privacy → Export profile and chats** for a backup. Temporary chats live in tab memory and disappear on reload.
- **Server storage:** Workspace notes, calendar events, saved preferences, reminders and tasks use `data/zoro.sqlite`. The document library and its full-text index use `data/library.sqlite`. Set `ZORO_DATA_DIR` to use another directory.
- **Models and credentials:** Local model files are installed separately. Server credentials can be supplied through environment variables. A model API key entered in the app stays in the current browser tab session.

The repository contains application source and setup instructions. Keep the data directory and model files outside source control.

## Ollama

On the same machine as Zoro, install Ollama, start its server, and pull a model, for example:

```sh
ollama serve
# In a second terminal
ollama pull qwen3:4b
```

Select **Settings → Ollama → Find models**, choose a model ID, then save. Zoro uses `http://127.0.0.1:11434/v1` by default. Set `OLLAMA_BASE_URL` if the Ollama server is reachable at a different address. Enable **Agent note tools** for models that support tool calling. Agent mode can draft plans in chat with tools turned off.

## Other OpenAI-compatible servers

For LM Studio, the default compatible endpoint is `http://127.0.0.1:1234/v1`. For llama.cpp, vLLM, or a different server, start Zoro with that server’s OpenAI-compatible API base:

```sh
COMPATIBLE_BASE_URL=http://127.0.0.1:8080/v1 node server.mjs
```

Select **Settings → Compatible API** and enter a model ID or use **Find models**. The server must implement `/chat/completions`. Model discovery additionally requires `/models`. For a provider that requires authentication, enter its API key in Settings or set `COMPATIBLE_API_KEY`.

## Server settings

Use `ZORO_PROVIDER=openai|ollama|compatible` to choose a default provider. Set `OPENAI_MODEL`, `OLLAMA_MODEL`, or `COMPATIBLE_MODEL` to choose a default model ID. Use `OPENAI_API_KEY` or `OLLAMA_API_KEY` when needed. Zoro listens only on loopback by default. Set `HOST=0.0.0.0` when running behind the authenticated Cloud preview.

Provider addresses are resolved by the Zoro server. In Cloud, localhost refers to the Cloud computer. To use Ollama on your own computer, run Zoro alongside it. Browser voice features depend on browser speech services and microphone permissions.

## Command center

- Say or type **Brief me for tomorrow**. Zoro reads your workspace calendar, notes, and saved preferences, then saves the briefing and displays its progress in Activity. Voice sessions read the result aloud. You can also use **Read aloud** on the completed task.
- Add events or import an `.ics` snapshot in **Workspace → Calendar**. Imports use the browser's local time zone and include the first occurrence of recurring events. They do not sync with the original calendar.
- Type **Remind me in 10 minutes to check the oven** or set an exact time in **Workspace → Routines**. Daily briefings run at the chosen time in the browser's time zone. Results are available in Activity. Enable browser notifications in Routines for alerts while Zoro is open. The server must be running to service reminders and routines. After a restart it processes overdue reminders and can catch up on the current day's briefing.
- In **Agent** mode, use **Plan: …** to enqueue a plan with the server-default model. Changes you make to the provider in the chat settings apply to interactive chat. Background plans use the model configured through the environment variables above.
- Task state, workspace calendar, notes, preferences, and routines live in `data/zoro.sqlite`. Set `ZORO_DATA_DIR` to keep the SQLite database elsewhere. Run one Zoro process per database.
- **Code studio** opens and exports individual JavaScript files. It proposes changes through the configured chat model, shows a diff for approval, and runs standalone scripts and `console.assert` checks in a time-limited, network-blocked browser worker. Project imports and package dependencies are outside this runner.
- **Settings → Enable “Hey Zoro”** requires on-device browser speech recognition and microphone access. The wake word is active while the current tab is open. Press the orb during playback to interrupt it.

## Voice and chat controls

The hosted preview uses local Whisper transcription and Piper speech playback. Piper runs on the same machine as Zoro and needs no voice API key. The preview uses Joe, a US-English voice from the [Piper voice collection](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/joe/medium).

For playback on a self-hosted Zoro server, install Piper and download the voice and its configuration into the same directory:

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

Zoro stores overlapping passages in `library.sqlite` under the same data directory as its workspace database. SQLite FTS5 ranks keyword matches locally. With **Docs** on, the active chat model receives up to four matching excerpts with source labels. Expand **Retrieved sources** under a reply to see the exact passages and their PDF page numbers. If the active model is remote, the retrieved excerpts are included in that model's request. Turn **Docs** off to skip retrieval for new replies.

Removing a document deletes it from the index. Source excerpts already saved with old replies remain part of their chat history.

If a local compatible model rejects a long chat, Zoro retries with recent context and, when needed, samples the start and end of the latest message. Replies disclose when context was reduced. Set `COMPATIBLE_CONTEXT_CHARS` to apply a smaller budget before sending chat to a constrained local runtime. Code Studio requires its complete source when proposing edits.

## Profile and privacy

Open **Profile & privacy** from the sidebar profile or Settings. The display name, workspace label and privacy settings live in the current browser. You can turn off browser history for new chat turns, disable document retrieval, or keep workspace preferences out of model-generated chat replies. Temporary chats disappear on reload. Workspace notes, documents, and tasks are managed separately. The profile export contains profile details, privacy preferences, and saved chats.

Use **Edit** in Documents to rename a document, replace its file, or exclude it from retrieval. In Workspace, you can edit notes, calendar events, saved preferences and daily routine times. Delete a chat from its options menu and use **Undo** within 12 seconds if needed.
