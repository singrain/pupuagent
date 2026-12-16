# Pupu on Linux · P3

Each machine runs its own Pupu. Linux keeps its own sessions, memory, tasks and pairing records, and keeps working when the Mac is off. The hub can be an access entry, and devices don't sync data automatically.

This phase supports background running and paired web chat. Admins can configure the model and view or revoke logged-in devices on the web. WeCom text DMs are supported, and WeChat can also receive voice transcripts, images and files. Pupu can work in an isolated working directory, upload documents on the web, view spaces and approve working-directory checks one at a time. Desktop control is not supported yet.

## Using Docker Compose

On Linux with Docker and Compose v2, from the repo root:

```sh
cd linux
(umask 077; cp -n .env.example .env)
chmod 600 .env
```

On first install leave the three model settings in `.env` blank. Adjust timezone, language and port as needed. After starting, wait until status shows `ready: true`, then generate an admin pairing code.

```sh
docker compose up -d --build
docker compose exec pupu node linux.mjs status
docker compose exec pupu node linux.mjs admin
```

Open http://127.0.0.1:39431 in a trusted browser and enter the 12-digit one-time pairing code shown in the terminal (valid 5 minutes). The first connection opens model setup. Enter an HTTPS service URL compatible with OpenAI Chat Completions (including the API prefix, e.g. `https://api.openai.com/v1`), a model name and a key. **Validate & save** sends a short test request that may cost a little; a failed validation keeps the old config.

### Accessing from another computer

By default the port is published only on the Linux machine. From another computer, set up an SSH tunnel, keep it open, then use the same address. If you change the port, update both tunnel sides and the browser URL.

```sh
ssh -N -L 127.0.0.1:39431:127.0.0.1:39431 user@linux-host
```

For a fixed public entry, set `PUPU_PUBLIC_URL` to your HTTPS domain (e.g. `https://pupu.example.com`, no path or port). Configure TLS on a reverse proxy on the same machine, keep the original Host and Origin, and forward to the local port. This creates no domain or tunnel. Avoid exposing the HTTP port directly.

## Managing the model and logged-in devices

- In Settings → Model & devices see the current model, logged-in devices and last access. Revoking another device makes it pair again. Changing the model or URL requires re-entering the key; the web never reads saved keys.
- To pair a daily-chat browser or the hub, run `docker compose exec pupu node linux.mjs pair`. Normal logins can't manage the model or devices. A new pairing code invalidates the previous unused one.
- Existing ordinary logins don't upgrade automatically. For admin rights, use an `admin`-generated code in a separate browser or profile. Grant admin only to trusted devices; admins can change the model service used by later chats.
- Web config lives in the volume as `linux-model.json`, directory 0700, file 0600. Keys are stored in plaintext; protect the host, volume and backups.
- To set the model centrally from the server, set `PUPU_MODEL`, `PUPU_BASE_URL` and `PUPU_API_KEY` in `.env` and recreate the container. The web model form turns read-only; removing the three restores the previous web config. 127.0.0.1 inside the container is the container itself. Docker admins can read environment variables; avoid sharing expanded config or container inspect output.

## Companion connections

After logging in with an admin pairing code and finishing model setup, open Settings → Companion connections. Ordinary pairing and hub logins have no channel management rights. The bot connects out to the external platform, so chat needs no public callback URL for Linux. Each channel binds one account and handles only that user's DMs. The two channels have separate sessions and share this Pupu's memory and abilities. Bind only your own account.

### WeCom

1. Prepare a WeCom smart bot dedicated to this Linux instance, in long-connection mode. Avoid using the same bot on Mac and Linux at once.
2. Enter the Bot ID, Secret and your member ID (userid) in that company. The member ID must match the sender in platform messages; a nickname won't do.
3. Click **Connect WeCom**. Save the config only after the subscription passes. DM the bot from that member account and confirm replies arrive. If connected but silent, check the member ID and the bot's visible range. To rebind, click **Forget** first, then enter the new config.

### WeChat

1. Click **Connect WeChat** and scan the QR code with your own phone's WeChat, then confirm in WeChat. If the phone shows a number, enter it on the page as prompted. Keep the page open while scanning.
2. The first connection needs WeChat's iLink login capability. If the QR code expires, refresh and regenerate. If credentials expire, forget the binding and scan again.
3. Send a text DM. The conversation appears in the web session list. You can send images or files directly and follow up in the same DM. Voice relies on WeChat providing transcript text. Group chats and video are not handled yet.

### Managing connections and reminders

- **Disconnect** keeps credentials, session bindings and existing reminders; click **Connect** again to resume. Restart resumes enabled connections automatically. Temporary network errors trigger retries.
- **Forget** deletes local channel credentials and keeps chat history. Rebinding creates a new session; old reminders don't move to the new account. To keep receiving them, choose a destination again on the task page.
- Start a conversation first, then set a task reminder to that channel. The platform may refuse proactive push, especially when the WeChat session context has expired. Check delivery state and results on the task page. The platform accepting a request doesn't prove the phone received it.
- Channel secrets and WeChat context are stored in plaintext in the private data dir as `linux-wecom.json` and `linux-weixin.json`, mode 0600. Protect the volume and backups. The web admin page never returns secrets. Revoking a web login and disconnecting a chat channel are separate actions.

## Working directory, attachments and spaces

On first start Pupu creates a separate `workspace` directory inside the data dir. Docker's default path is `/var/lib/pupu/workspace`. See the actual path in web Settings → Folders. Paired users and bound chat accounts share its files. File operations can be turned off in the ability centre.

- Upload PDF, DOCX, XLSX, images or text in web chat. Pupu extracts document text on Linux and gives the result to the configured model. Excel reads cells in sheet order without running formulas or macros. Word extracts body text; PDF needs extractable text, no OCR yet. WeChat DMs also accept these formats, with JPG, PNG, GIF and WebP images. Image understanding depends on the model. At most 5 attachments per message, 10 MB each and 20 MB total, plain text 256 KB each. Resend separately when download fails or the format is unsupported. WeCom still takes text only.
- You can tell Pupu directly to create a schedule board in the working directory, save it to board/index.html and import it as a space. Open Spaces in the web sidebar or mobile settings to view it. Local resources referenced by the page load together, and file edits persist. Temporary in-page interaction state isn't written back to Linux.
- The working directory is read-write. File tools refuse out-of-bounds paths, symlinks, multiple hard links and special files. Don't put keys or other services' data in the working directory. For a custom directory, set `PUPU_WORKSPACE` to its absolute path before starting. Mount it into the container separately and give the service account read-write access. Changing the path doesn't migrate existing files or spaces.
- Commands are read-only checks only, confirmed per call in the requesting web or chat. Available by default: `pwd`, `ls [path]`, `wc -l file` and `sha256sum file`. These run directly in the working directory without shell tools installed.
- An isolated shell is offered only when `bubblewrap` and `prlimit` are installed on Linux and the actual isolated-launch test passes. The working directory is mounted read-only at `/workspace`, no network, commands max 60 seconds, output max 64 KB. When the container disables user namespaces, the four checks above still work without raising container privileges. Background scheduled tasks get no command confirmation.

## Maintenance

- After editing .env run `docker compose up -d`; add `--build` after updating code.
- Run `docker compose exec pupu node linux.mjs revoke-all` to revoke paired access.
- `docker compose down` stops the service and keeps the volume. Adding `-v` deletes the volume. Stop the service before backing up.
- The service runs as a non-root user. Don't share one data directory between instances.

## Running Node.js directly

Verified with Node.js 24.14.0. On Linux as a separate ordinary user, start it and configure on the web. The examples start from the repo root.

```sh
cd harness
npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
node server.mjs --headless
```

In another terminal, as the same user inside harness, run `node linux.mjs admin` to generate an admin pairing code. You can also run `node linux.mjs status`, `node linux.mjs pair` or `node linux.mjs revoke-all`. Admin commands go through a private socket in the data dir. The default dir is `~/.local/share/pupu` and should be 0700. With a custom `PUPU_DATA_DIR`, set the same path in both terminals. When specifying the model by environment variable, `PUPU_API_KEY_FILE` can point at a key file readable only by you, alternative to `PUPU_API_KEY`.
