# Pupu colleague pilot

## Requirements and installation

- Apple Silicon (M-series) Mac, macOS 15 or later. Intel Macs are unsupported.
- An internet connection and your own supported model provider API key. Provider charges and availability are separate from Pupu.
- Open the DMG and drag Pupu to Applications. Eject the disk image, then open the installed application. Do not run it from the mounted DMG.
- This pilot is ad-hoc signed, not Developer ID signed or notarized. If macOS blocks it, only use System Settings > Privacy & Security > Open Anyway when your organization's policy permits it and you trust the supplied checksum. Do not disable Gatekeeper, SIP, or company security controls. If policy disallows this exception, wait for the notarized release.
- Each tester uses their own Mac profile. Do not use the developer's API key, remote link, pairing code, or Codex route. A pilot installed alongside another Pupu version uses the same profile on that Mac; it is not a separate data sandbox.

## First conversation

Ask Pupu to configure a model, for example: “Set up my model using DeepSeek” or “Change my model provider.” Supply your own provider, model name, API endpoint when needed, and API key in the configuration flow. API keys are stored in macOS Keychain. Do not include a key in feedback or screenshots. Verify a short conversation before giving it work.

The current interface supports Simplified Chinese, Traditional Chinese, English, Spanish, Portuguese, Japanese, and Korean, following the system language. Other languages fall back to English.

## Permissions and remote access

Permissions are requested when needed. Begin with a disposable test folder. Folder access, commands, host commands, and desktop control have separate scopes. Host commands run as your logged-in user and can access resources beyond the command sandbox; review the actual scope before choosing Always Allow. Grants can be removed in Settings > Permissions.

Accessibility permits UI inspection and control. Screen Recording is separate and is needed for screenshots/visual tools; text-only inspection does not imply screenshot permission. Microphone and speech recognition apply to voice input. macOS privacy and initial Keychain prompts must be handled on the Mac; phone approvals cannot replace them.

For phone access, enable the web connection in the capability center, obtain your own HTTPS link and pair with a fresh one-time code. Choose the login lifetime you prefer. The Mac must remain awake, online and running Pupu. Treat the paired phone as access to the same Mac profile, including its conversation and permission requests. Revoke devices or disable the web connection to end access. Do not share pairing codes or authenticated browser storage.

Codex collaboration is optional and requires a separately installed, authenticated Codex client or CLI and your own conversation binding. Missing Codex must not be treated as a requirement for ordinary model chat.

## Stop, revoke, quit, and cleanup

Use Stop to cancel active work. Removing a grant restricts subsequent operations; it does not undo completed actions. Cancel future scheduled tasks separately. Disable web access and revoke paired devices before leaving a pilot unattended. Quit Pupu normally after stopping work.

To reset **your own pilot data**, first stop work, cancel future tasks, revoke permissions/devices, disable web access, and quit Pupu. Export anything you need. In Finder > Go > Go to Folder, open `~/Library/Containers/com.personalagent.pupu` and move only that Pupu container to Trash. It contains history, memory, settings and legacy preferences; removing only its support subfolder can leave migration settings behind. With Pupu closed, remove the current preference domain with `defaults delete com.personalagent.pupu` (a missing-domain message is harmless). In Keychain Access, remove only the generic password with service `com.personalagent.pupu.model` and account `current` if you want to remove the model key. Do not delete the login keychain or unrelated credentials. Log out on paired browsers and remove that site's storage/bookmark. Optionally remove Pupu.app and the downloaded DMG. Remove its system privacy entries manually if no longer needed; do not reset privacy permissions globally.

Trash and backups can still contain sensitive data. Restoring a profile can restore grants and pairings. This cleanup does not remove files in authorized folders, your Codex profile, provider-side history, sent mail, or Git pushes. Local cleanup is not provider-side deletion.

## Known limitations and feedback

- This is a familiar-tester preview, not a production security or reliability guarantee.
- Ad-hoc signature changes can cause first-launch warnings and repeat Keychain/privacy authorization after updates, even after Always Allow.
- Locked screens, focus changes, sleeping Macs, and app-specific Accessibility support can prevent desktop operations. Keeping computation awake does not provide an unlocked UI session.
- Model/network failures and optional third-party service limits remain possible. Inspect completed command results before repeating work with side effects.
- Selection/quotation controls may cause visual scroll movement. Report wrong/empty copied text, lost quotes, or lost/cross-session drafts as data bugs.
- Existing automated tests and package verification do not constitute clean-machine acceptance. A second Mac with no developer tools, caches or external drive must still be tested.

Text and tool results may be sent to your configured model; searches may use the provider or Exa; remote traffic uses Cloudflare. Local session logs can contain conversation text, file contents, command output and paths. Do not send the entire data folder as feedback.

Report the DMG filename/version/commit, macOS version, chip, action taken, and a redacted error or screenshot. Include whether it happened in compact chat, large chat, or phone web. Never send API keys, pairing tokens or private documents. The supplied manifest and SHA256 identify this frozen build; a checksum confirms bytes, not publisher identity.
