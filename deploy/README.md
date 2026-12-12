# Self-host Oni

The production setup uses PostgreSQL, a durable worker, Ollama, Kokoro ONNX and Whisper. All containers are private except a loopback web port. A separate owner sign-in protects the app and its API.

**Release status.** Commit `bc30e8b` passed the production API, Chrome, Compose, model inference, voice, backup and restore checks on December 12, 2026. The image and runtime scans reported zero high or critical findings. Repeat the manual **Zoro checks** workflow before rollout because base images and advisory data change. [Verified release run](https://github.com/ch-sathya/ZORO/actions/runs/48944041031)

The Compose build updates the Ollama base image using `deploy/Dockerfile.ollama`. For upgrades, back up first, then run `docker compose build --pull --no-cache` and `docker compose up -d --wait` to refresh the installed system packages and recreate changed services. Existing model and database volumes are reused.

## Start a private server

On an always-on Linux machine, install Docker Compose, Node.js 24 for the local password helper, and Tailscale. Enroll the server and your devices in the same private tailnet. Enable HTTPS for the tailnet and use the server's HTTPS hostname as `ZORO_ORIGIN`.

1. Clone the repository and run `npm ci` and `cp .env.example .env`.
2. Set two independently generated values from `openssl rand -hex 32` as `POSTGRES_PASSWORD` and `ZORO_SESSION_SECRET`. Run the following in Bash and copy the resulting Argon2id hash between the single quotes in `ZORO_PASSWORD_HASH`.

   ```sh
   read -rs -p 'Oni password: ' zoro_password
   printf '%s' "$zoro_password" | node scripts/hash-password.mjs
   unset zoro_password
   chmod 600 .env
   ```

3. Optionally install Piper voices in `models/piper/`. Each model needs a matching pair, for example `en_US-joe-medium.onnx` and `en_US-joe-medium.onnx.json`. The app scans the mounted directory at startup. After adding another pair, run `docker compose restart app`, refresh the browser, choose **Settings → Voice → Playback voice**, and save. The sample player is in Settings. Spoken replies play without an on-screen player.
4. Run `docker compose up -d --build` and `docker compose exec ollama ollama pull qwen2.5:3b` or pull the model ID in `.env`. The first voice start downloads Kokoro ONNX weights, voice embeddings and Whisper into the persistent model cache. Keep outbound HTTPS available to the GitHub and Hugging Face model repositories on first startup.
5. Run `tailscale serve --bg http://127.0.0.1:3000` using your configured local port. Use **Serve**, with access limited to your tailnet. Open the HTTPS URL on each device and sign in.

### Check access from your laptop and phone

On the host, run the following from the repository root. Substitute your configured port if you changed `ZORO_LOCAL_PORT`.

```sh
docker compose ps
curl --fail http://127.0.0.1:3000/healthz
docker compose exec ollama ollama list
tailscale serve status
```

The health endpoint should return `{"ok":true}`. Open the HTTPS address reported by Tailscale Serve on both devices, sign in, and send a short message. If the health check passes but chat fails, compare the installed model ID with **Settings → Model**. If the phone cannot open the page, check its tailnet connection and verify that `ZORO_ORIGIN` matches the HTTPS origin. Allow microphone access on the phone when testing voice input.

An 8 GB RAM CPU machine is a starting point for a single user with a small quantized Ollama model. Reserve at least 20 GB of free space for images, build layers and model caches, plus space for documents and backups. Measure voice and chat latency with your actual CPU and model.

The app and worker store owner settings, chat history, notes, events, routines, tasks, documents, passages and indexing jobs in PostgreSQL. Original files are held in a private volume and downloaded through the authenticated app. Temporary chats stay in tab memory. Provider keys come from server environment variables. Production chat changes use versioned saves and remote devices receive revision updates through an event stream.

## Change the owner password

Generate a replacement Argon2id hash with the password helper in step 2. Replace the hash in the private server environment and run `docker compose up -d --force-recreate app worker`. The new hash invalidates existing sign-in cookies. Sign in again on each device.

## Optional integrations

- For web search, set a random `SEARXNG_SECRET` and `SEARXNG_URL=http://search:8080`. Start Compose with `docker compose --profile search up -d`. The **Web** control opts the current model request into search and replies display source URLs. SearXNG sends the query to its configured upstream engines.
- Set `ZORO_CALENDAR_URL` to a trusted HTTPS iCalendar subscription and `TZ` to its intended display timezone, for example `Asia/Kolkata`. Recreate the worker and app after updating environment values. The worker refreshes read-only entries every 15 minutes, imports up to 90 days ahead, and keeps the last good feed when a refresh fails. Subscription URLs remain server-side.

## Migrate, back up, and restore

Stop the old app or take a consistent backup of both SQLite files before copying them. Export saved browser chats from **Profile & privacy**. Mount a copy of both SQLite databases and the optional browser JSON export into an app container with a read-only bind. Stop the new worker during import.

```sh
docker compose stop worker
docker compose run --rm --no-deps -v "$PWD/legacy-copy:/legacy:ro" app \
  node scripts/import-legacy.mjs /legacy /legacy/browser-export.json
# Review the dry-run counts and resolve conflicts, then apply the same import.
docker compose run --rm --no-deps -v "$PWD/legacy-copy:/legacy:ro" app \
  node scripts/import-legacy.mjs /legacy /legacy/browser-export.json --apply
docker compose start worker
```

Omit the JSON argument when there is no browser export. Import preserves existing IDs and indexed passages. Original uploads added before this release can only be recovered from your own copies.

`scripts/backup.sh /absolute/backup/path` briefly stops app and worker writes, then archives PostgreSQL and uploads with checksums. Put it on your host's daily scheduler and protect the backup directory. For example, use a daily cron entry at 03:20 in the host timezone:

```cron
20 3 * * * /absolute/path/to/ONI/scripts/backup.sh /absolute/private/zoro-backups
```

Validate an archive with `scripts/restore.sh /path/to/backup.tar.gz --check`. Rehearse a full restore on a separate deployment using `--replace` before using it on your live instance. The restore replaces database state and the upload volume. Keep a separate copy of `.env` in secure storage.

## Release and rollback

Make a backup before switching versions. If upgrading a deployment that used the earlier Debian-based PostgreSQL image, restore the logical backup into a fresh PostgreSQL volume on the new image so indexes are rebuilt with the new system locale. Keep the earlier volume available for rollback. In staging, run the production integration tests against a disposable PostgreSQL database. Confirm web and voice health, two-device settings sync, and full phone-browser operation. For rollback, stop app and worker, check out the preceding Git revision, and rebuild. For a rollback across an incompatible schema or to the old SQLite release, restore the matching backup before exposing the old app.

Record the commit and results in the release checklist before exposing the instance:

- [ ] The **Zoro checks** workflow passes on the release commit. Run it manually to include the Compose build and scans of the app, voice, PostgreSQL, Ollama and optional search images. Resolve every high or critical finding before deployment.
- [ ] Verify Tailscale HTTPS from both devices, confirm only the app's loopback port is published, and confirm an unsigned, expired or logged-out session cannot access owner data.
- [ ] Verify Ollama streaming, speech playback with both Kokoro voices, each installed Piper voice, and a real phone microphone over HTTPS. Test permission denial and the mobile keyboard as well as the successful flow.
- [ ] Rehearse the legacy import and a full backup restore on disposable staging volumes. Compare owner records, document searches and original bytes, then practice rolling back the release.
- [ ] Confirm the backup schedule, run a production smoke test and record the private URL and deployed commit.
