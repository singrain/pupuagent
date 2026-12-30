# Portable backups

Use Settings → Backup and migration on macOS or Windows system settings. Choose two separate folders you control, preferably on different volumes. Keep the matching timestamped key directory somewhere private. Anyone with both files can read the data. There is no key recovery. Never paste a key into chat.

To recover, select the two timestamped directories containing `data.pupubak` and `recovery.key`. The app creates a new `Pupu-restored-…` folder alongside the encrypted file. **Recovered files are plaintext.** Use a private local disk, and copy the backup there before restoring if it was on a shared drive. Recovery leaves the running profile alone. To adopt the recovered profile, quit Pupu, keep the old data directory separately, then place the recovered directory at the destination harness data path with the correct account ownership. Configure the model and pair devices again.

## Node.js 24 on macOS, Windows and Linux

Run the following from a source checkout, substituting your paths. Use the OS account that owns the data. Create the parent directories first. Use a new output file or destination each time. Prefer an idle or stopped host for a consistent view across files.

```sh
node harness/portable-backup.mjs key /private/location/recovery.key
node harness/portable-backup.mjs backup /path/to/data /backup/data.pupubak /private/location/recovery.key
node harness/portable-backup.mjs restore /backup/data.pupubak /path/to/new-data /private/location/recovery.key
```

The CLI accepts optional absolute registered Space directories after the backup key argument. This explicitly includes their contents. Only specify dedicated Space directories. In the desktop dialog, select additional registered Space folders individually after checking the displayed paths. Other external directories are skipped. Review the skipped list in the result. The app and CLI use the same authenticated AES-256-GCM format and random 32-byte key files.

For opt-in daily snapshots set both `PUPU_BACKUP_DIR` and `PUPU_BACKUP_KEY_FILE` in the harness environment before startup. Use a dedicated writable directory per profile and a pre-generated key outside the data directory. The host checks after one minute and then hourly. It keeps the latest seven UTC daily snapshots named `pupu-PROFILE-YYYY-MM-DD.pupubak`. No catch-up for days the host was off. Keep the corresponding key separately. Use the CLI to restore a daily snapshot. Errors are logged as `PUPU_BACKUP_FAILED`. Check that new files actually appear. Existing Linux whole-instance backup and rollback commands remain separate.

## What travels

- Session files including embedded images, indexed conversations, character settings and a SQLite memory snapshot. Project folders must be selected again. Conversations and user files can themselves contain sensitive information.
- Task definitions and run history. Imported tasks are cancelled. Recreate desired schedules and select destinations on the new host.
- Registered Space directories under the built-in workspace, remapped under the new profile, and file-backed Space storage. External Space files require explicit selection. WebKit website data stays on the Mac.
- Shared boards as disconnected archives without pairing material. Reconnect intentionally using a fresh invitation.
- Skill files under `migration/skills` and an MCP inventory under `migration/mcp.json`. Review and reinstall manually. MCP authentication, arguments and full URLs are omitted.

Model and channel credentials, login sessions, device trust, command approvals and synchronization keys stay on the original host. Arbitrary workspace files are outside this snapshot. Limits are 64 MiB of included data, 10,000 files, portable names, regular files and directories only. The output filesystem must support hard links for atomic publication. Keep the original until you have verified the recovered data.
