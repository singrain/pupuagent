# Product localization

Pupu supports Simplified Chinese (`zh-Hans`), Traditional Chinese (`zh-Hant`), English (`en`), Spanish (`es`), Portuguese (`pt`), Japanese (`ja`) and Korean (`ko`). Unsupported primary languages fall back to English. An explicit Chinese script takes precedence over the region; otherwise Taiwan, Hong Kong and Macao select Traditional Chinese. Portuguese and Spanish regional variants share one translation each.

## One catalog, three clients

`harness/remote-web/localization.json` contains the product copy and its translations. Existing Simplified Chinese copy is used as the source key, with numbered placeholders for values. Flutter declares this file as an asset, Node reads the same file, and the native host reads the bundled copy. No translation service, API key or extra runtime is required.

- Mac resolves the current Flutter system locale before startup, registers the seven Material/Widgets localizations, and observes locale changes without replacing the open chat or its draft.
- The web client resolves `navigator.languages` independently. Only elements explicitly marked for localization and product-generated labels are translated. A phone can use a different language from its Mac.
- Web requests carry a normalized locale. Private host calls capture that request's locale for native approval dialogs. Async request context keeps concurrent language settings isolated. Locale metadata cannot edit the offered approval scope.
- Native permission labels, window-selection explanations and privacy usage descriptions use the same catalog. `InfoPlist.strings` files are copied into the bundle before signing.
- New scheduled tasks save their creation locale so a reminder or model task can recover in that language. Existing tasks without a locale use the Mac startup language. This adds no retry or replay behavior.
- The model receives a default reply-language instruction. Explicit user preferences and the latest message's language take precedence. The old bundled instruction to always default to Chinese is removed at runtime without editing existing user data.

## Keep content and actions intact

Do not translate user messages, model output, file paths, names, code, identifiers, secrets, or historical content. Pass such values as formatting arguments; the formatter substitutes them once without recursively processing inserted text.

Keep action identifiers and state keys independent of display labels. Existing action IDs remain compatible; localized setup commands normalize only explicitly recognized commands. The `labelKey` response field lets the Mac re-render status labels after a system-language change. Approval scope identity ignores locale metadata. Authorization denial is classified using stable error codes, not translated messages. Typed capability grants retain the same keys in every language; new exact grants use the native operation identifier, with legacy lookup retained.

New product copy must have all six translations in the catalog. Use `tr(source, args)` in Flutter/Node/web and `PupuNative.text(source, args, locale:)` in native code. Capture the request locale before asynchronous work; never use a mutable global locale for remote operations. Rebuild the native privacy strings if their catalog entries change.

## Validation

- `node scripts/check-localization.mjs` checks translation completeness and placeholder parity.
- `scripts/manual/test-localization.sh` executes production Swift formatting and authorization-scope construction against the shared catalog.
- `scripts/manual/test-operation-trust.sh` and `scripts/manual/test-operation-approval.sh` verify existing approval, denial, cancellation and revocation behavior with isolated preferences.
- Flutter tests cover all seven settings layouts at a compact width, action IDs, locale resolution, and draft preservation during a system-language change.
- Backend tests cover onboarding, secret-step cancellation, async locale isolation, browser UI-only translation, remote approval context, idempotent retries and reminder recovery.

This iteration follows the system/browser language. It does not add an application-specific language picker or rewrite old conversations.
