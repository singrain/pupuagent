# Pupu on Linux

Each machine runs its own Pupu. Linux keeps its own sessions, memory, tasks and pairing records, and keeps working when the Mac is off. The hub can be an access entry, and devices don't sync data automatically.

This phase supports background running and paired web chat. Admins can configure the model and view or revoke logged-in devices on the web. WeCom text DMs are supported, and WeChat can also receive voice transcripts, images and files. Pupu can work in an isolated working directory, upload documents on the web, view spaces and run offline commands with one-time or persistent grants. Desktop control is not supported yet.

## Native systemd install

Use a fresh x86-64 or ARM64 glibc host with systemd, such as Ubuntu 24.04.
The native installer needs Python 3.9+, CA certificates, GNU tar, xz, util-linux,
OpenSSL and libseccomp2. It verifies and installs private copies of Node.js
24.14.0 (including npm) and cloudflared. Existing Node.js and proxy services
are left alone. Allow outbound HTTPS to nodejs.org, GitHub and the npm registry.
On Debian or Ubuntu install missing prerequisites first.

```sh
sudo apt-get install python3 ca-certificates tar xz-utils util-linux openssl libseccomp2
```

From a trusted checkout, install the latest stable Linux asset from
[GitHub Releases](https://github.com/singrain/pupuagent/releases) with
`python3 linux/maintenance.py install`. Review the version and confirm the
download. The bootstrap verifies the GitHub SHA-256 digest and the embedded
package version before invoking sudo. It stops if the latest release contains
only a Mac download.

To install directly from a trusted checkout or an unpacked release instead, run

```sh
sudo ./linux/pupu install
sudo pupu status
sudo pupu admin
```

Installation enables startup at boot and checks readiness through a private
socket. The service runs as a dynamic user. Default access is loopback only.
For a remote server use the SSH forwarding instructions below, then open
http://127.0.0.1:39431 and enter the admin code to configure the model.
Never share admin codes. For a desktop hub entry use `sudo pupu pair` instead.
The newest unused code replaces the previous one and expires after five minutes.
The bound WeChat owner can request a regular code with `/remote`.

Use `sudo pupu start`, `sudo pupu stop`, `sudo pupu restart` and
`sudo pupu logs` for service management. Edit `/etc/pupu/pupu.env` and restart
to change the port, time zone or HTTPS origin. Keep the file private.
`sudo pupu uninstall` disables the service and removes the installed application
while preserving configuration and `/var/lib/pupu/data`, including paired devices
and credentials. Reinstallation reuses those files.

An existing service, application directory or CLI blocks a fresh installation.
Do not run the installer as an upgrade for a manual deployment. For those
deployments use the existing service manager and run `node linux.mjs status`
or `node linux.mjs pair` with the service's data directory and runtime.

## Native updates and rollback

These commands apply to installer-managed instances. A manual service or Docker
container is not automatically adopted. The default source is the latest
stable release of `singrain/pupuagent` on GitHub. No account, signing key or
custom server is required for interactive updates.

```sh
sudo pupu check
sudo pupu update
```

Checking reads metadata only. Updating asks for confirmation before downloading
a newer Linux asset. A missing package, missing digest, checksum mismatch or
declined prompt leaves the running service untouched. The SHA-256 digest comes
from the same GitHub release as the archive. This detects corrupt downloads
but does not independently authenticate the publisher. Automatic updates never
install these unsigned assets.

For a local update, check out a trusted revision in a separate directory. Passing
a local path explicitly accepts that source, including same-version rebuilds.
Only use a checkout you trust to execute as root.

```sh
sudo pupu version
sudo pupu check /path/to/checkout
sudo pupu update /path/to/checkout
sudo pupu status
```

Preparation runs before stopping the service. Busy instances decline maintenance.
Updates back up the old state and configuration, switch the release, and wait
for readiness. A failed startup restores the previous code and snapshot.
A changed systemd service file requires a manual migration. To switch back to
the last working program while keeping current data, run `sudo pupu rollback`.
It swaps the two releases. Stop automatic updates first if pinning an old version.
For incompatible data use the matching pre-update snapshot. Restarting interrupts
open sessions and any temporary tunnel. Request a new URL if needed.

### Publishing with the Mac release

Run `python3 linux/release.py dist` from a clean checkout with a new output
directory. The Mac marketing version in pubspec.yaml and harness/package.json
must match. Attach **Pupu-X.Y.Z-linux.tar.gz** to the same **vX.Y.Z** GitHub
release as the Mac DMG. The single source archive supports x86-64 and ARM64.
GitHub's automatically generated source archives have a different layout.

The Linux workflow on a version tag or manual dispatch builds a Pupu-Linux
artifact after both native checks pass. Extract the tarball from the workflow
artifact before attaching it. The workflow does not publish or edit releases.

### Optional signed release feed

With a trusted release directory URL in `/etc/pupu/channel` (one HTTPS URL,
no query or fragment) and its independently verified public key in
`/etc/pupu/release.pem`, run `sudo pupu check --signed` or `sudo pupu update --signed`.
No signed feed or automatic schedule is configured on installation. Protect
both files against non-root writes. Only strictly newer X.Y.Z versions with a
valid manifest signature and matching archive digest are installed from the feed.
Use `sudo pupu auto-on` to validate the feed and enable the systemd timer.
It runs daily between 04:00 and 04:30 server time. Use `sudo pupu auto-off`
to disable it. Review `journalctl -u pupu-update.service` for failures.

Release operators can build an archive from a clean trusted checkout with
`python3 linux/release.py /path/to/new-output --sign /secure/release.key`.
Use an RSA signing key outside the checkout and distribute its public key over
an independent trusted channel. Publish release.tar.gz, release.json and
release.sig together at the feed URL. Increment the harness package version
and its lockfile before publishing. The GitHub asset does not require --sign.

## Backups and migration

```sh
sudo pupu backup
sudo pupu backup /secure/new-snapshot.tar.gz
sudo pupu restore /secure/new-snapshot.tar.gz --confirm
```

Backup briefly stops the running service to capture consistent databases and
channel cursors. Use a new path. The default directory is
`/opt/pupu-backups`. Snapshots include the service data directory and pupu.env.
They contain plaintext secrets and paired access. Keep them private, encrypt
off-host copies and transfer them over a secure connection. Inspect free space
and retain backups according to your needs. There is no automatic pruning.
External workspace mounts, reverse proxy settings, release keys and service
units must be provisioned separately. Backups reject links and special files
except the transient control socket, which is skipped.

To migrate across architectures, back up then stop the source instance. Install
a compatible version on the destination, transfer the archive, then restore.
Restore replaces data and configuration after taking a safety snapshot. Only
restore trusted archives. Verify the model, channels, task schedule, public origin
and directory permissions before resuming work. Reauthorize folders if their
identities changed. Never run two copies of the same WeChat binding or scheduler.
An older service on the same machine must be stopped before the new instance
can bind the port.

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

For the Mac hub, add a machine with its accessible URL and a regular pairing
code. The Linux target does not host the hub. If the Mac already uses 39431,
choose a free port for Linux and use the same port on both sides of the SSH
forward. The target checks the exact Host and Origin. Linux only starts a temporary public tunnel on an explicit request.

### Getting a link through personal WeChat

Send `/remote` or a direct owner private message such as `打开远程连接`, `帮我开一下远程连接`, `把远程连接打开`, or `给我发个远程地址和配对码`. Natural-language matching only applies to direct owner text and bypasses model inference and chat history; explanatory or quoted messages do not trigger it. It returns
the configured HTTPS origin or reuses the current temporary URL. Without an
origin, it starts a public Cloudflare Quick Tunnel on demand. The reply includes
a single-use, five-minute regular code. This replaces any outstanding code,
including an admin code. Do not forward the reply. Code expiration does not
close the tunnel or expire an existing device login.

Use the URL and code in the Mac hub or a browser. A normal login can chat and
open spaces on this host, including saved interactions. Administration requires
a separate admin login. Send `/remote off` (or `关闭临时连接`) to stop the
temporary tunnel. This does not revoke devices or disable a fixed domain.
A service restart ends a temporary tunnel. Request a fresh link if it changes.

Native installs and Docker builds download a pinned cloudflared release from
GitHub and check its SHA-256. Manual installations can set
`PUPU_CLOUDFLARED` to an absolute executable path in the service environment.
Fixed domains work without that binary.

For a fixed public entry, set `PUPU_PUBLIC_URL` to your HTTPS domain (e.g. `https://pupu.example.com`, no path or port). Configure TLS on a reverse proxy on the same machine, keep the original Host and Origin, and forward to the local port. This creates no domain or tunnel. Avoid exposing the HTTP port directly.

## Managing the model and logged-in devices

- In Settings → Model & devices, admins can test a connection without changing the active model, or verify and switch. Each probe makes a real request to the provider and may incur a charge. Saved keys are never returned to the browser. A failed check leaves the active connection intact.
- You can save up to 20 OpenAI-compatible endpoint and model pairs. Saving the same pair again replaces its key after verification. To remove the active profile, switch to another one first. Existing single-model installations need no migration step. Revoking a device requires it to pair again.
- Settings has direct links to tasks, memory, folders, abilities and companion connections. The ability center covers built-in tools, remote MCP services and Skills. Local stdio MCP processes, macOS desktop control, native Live mode and Codex collaboration remain unavailable on this host. Personal WeChat and WeCom are supported. Discord is deferred.
- Settings → System status is admin-only. It shows the harness version, process uptime and memory, configured time zone, pending tasks, channel status and data-volume usage. The size scan excludes external mounts outside the data directory and skips symbolic links. It reports partial results after 20,000 entries or two seconds. The latest 12 error summaries from the last seven days include only timestamps, known phases and HTTP error statuses. They omit provider messages, chat text, paths, endpoints and keys.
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

## Unattended operation

- Set `PUPU_TIME_ZONE` to an IANA time zone. It controls both scheduled actions and the morning recap. The status command reports the effective zone. Recaps stay in the default conversation. Private channel messages can delay delivery while you are active but their contents never enter the recap.
- Open Tasks on the web for the last 12 execution records per task. Admins can run pending tasks early and retry safe failures. A one-time reminder is consumed when run early. Recurring tasks keep their original clock schedule. After downtime the scheduler runs one overdue occurrence and skips the accumulated backlog.
- A failed lookup or connection can retry after 30 seconds, 2 minutes and 10 minutes if no action started. An interrupted action with uncertain effects needs review. Enabled MCP tools and Skill guides remain available to scheduled turns. The unattended model cannot install extensions, run shell commands or write personal memories.
- When a bound channel is offline, the saved result waits for up to three delivery retries on the same schedule. A lost acknowledgement is marked unconfirmed and never retried automatically. Changing accounts cannot redirect queued messages.
- Memory uses the same SQLite history, project scopes, pinning and relevance ranking as desktop. Inactive facts lose ranking weight without being erased. Keep the whole data volume when migrating, including the remote receipt index used to reject duplicate requests after restart.
- Docker rotates the service log at 10 MB and retains three files. Application diagnostics retain seven days. Recent web receipts stay in memory and older request identifiers move to SQLite without message bodies.

## Working directory, attachments and spaces

On first start Pupu creates a separate `workspace` directory inside the data dir. Docker's default path is `/var/lib/pupu/workspace`. See the actual path in web Settings → Folders. Paired users and bound chat accounts share its files. File operations can be turned off in the ability centre.

- Upload PDF, DOCX, XLSX, images or text in web chat. Pupu extracts document text on Linux and gives the result to the configured model. Excel reads cells in sheet order without running formulas or macros. Word extracts body text; PDF needs extractable text, no OCR yet. WeChat DMs also accept these formats, with JPG, PNG, GIF and WebP images. Image understanding depends on the model. At most 5 attachments per message, 10 MB each and 20 MB total, plain text 256 KB each. Resend separately when download fails or the format is unsupported. WeCom still takes text only.
- You can tell Pupu directly to create a schedule board in the working directory, save it to board/index.html and import it as a space. Open Spaces in the web sidebar or mobile settings to view it. Local resources referenced by the page load together, and file edits persist. Admins can also create a page from a title and optional HTML, import an authorized directory containing index.html, rename, pin, change icons or unregister a space without deleting its files. Edit and update actions prepare a chat draft with the page context. Review and send it to use the usual file and command permissions.
- Paired browsers share localStorage per registered Linux space (512 keys, 160 KiB of serialized data). Wait for saving to finish before leaving. A stale browser must reload before writing again. Removing and reimporting a space gives it a fresh storage identity. sessionStorage remains temporary.
- The isolated page can request a reload or provide context with window.pupuSpace. Running a task requires an admin click, confirmation and an ID listed in the current pupu.json tasks array. The page cannot run a refresh script directly.
- The working directory is read-write. File tools refuse out-of-bounds paths, symlinks, multiple hard links and special files. Don't put keys or other services' data in the working directory. For a custom directory, set `PUPU_WORKSPACE` to its absolute path before starting. Mount it into the container separately and give the service account read-write access. Changing the path doesn't migrate existing files or spaces.

### Authorizing folders and commands

Web admins can open Settings → Folders to create a named project under the private projects directory, or to grant a subdirectory of a mounted parent. For example, mount a dedicated projects volume at `/projects`, set `PUPU_WORKSPACE_ROOTS=/projects` in the service environment, then enter `/projects/reports` in the form. Separate multiple parent paths with a colon. Each directory must already be accessible to the service account. Granting access never changes OS permissions. Use dedicated storage, without unrelated credentials, nested mounts or untrusted concurrent writers.

The first workspace remains the default. Removing an extra folder revokes its command grants and keeps its contents. Replaced or missing directories are skipped on restart. File access is shared by all connections to this Pupu.

Web admins and bound WeChat or WeCom owners can approve a command once or remember the decision for the current connection, workspace and mode. Read and write grants are separate. Revoke grants under Settings → Folders. The last 100 access events record the folder, channel, mode, command fingerprint and outcome without storing raw command text in the access log. Background, delegated and scheduled work cannot request commands.

- `run_command` defaults to `read`. Use `write` for output files. Both modes run offline, with a 60-second limit and 64 KiB combined output cap. Direct host execution is unavailable.
- The service probes bubblewrap first, then Landlock ABI 3 with libseccomp on x86-64 or ARM64. The latter needs Python 3, libseccomp2 and prlimit. System runtime files remain readable. With bubblewrap the project is mounted at `/workspace`. With Landlock the actual path is used. Prefer relative paths. If neither backend works, the built-in checks are `pwd`, `ls [path]`, `wc -l file` and `sha256sum file`.
- `install` requests separate approval for each registry download, such as `npm install is-number@7.0.0` or `pip install six==1.17.0`. Pupu verifies the published digest before unpacking a single npm tarball or compatible pure Python wheel under the selected working directory. No install hooks, overwriting, source builds, system installs or automatic transitive dependencies. Run Python from the same directory to use its local packages. Downloaded code is third-party content.
- The container includes the runtime dependencies. Host kernel and container restrictions still apply. Check available commands in Settings → Folders before relying on shell execution.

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
