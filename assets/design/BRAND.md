# Pupu brand assets

User-approved direction: 2026-11-09. Implementation is on `main`.

## Source fidelity correction

The colored desktop character now uses five complete cutouts from the user's
approved sheet, `pupu-approved-reference.png`, under `pupu-states/`.
The earlier generated featureless body plus procedural eyes/hands did not match
that sheet closely enough and is superseded. It is no longer an app asset.

`tool/cut_character_sprites.py` performs the direct slicing requested by the user:

- Crop the five original poses; do not generate new poses or redraw features.
- Convert the warm background to transparency and exclude the floor shadow.
- Keep original RGB for opaque character pixels, with an assertion to check it.
- Unmatte the narrow antialiased contour; do not repaint the character interior.
- Place every state on a 480×360 canvas with the same foot baseline, without
  resizing individual poses. `pupu-states/source-map.json` records the crop bounds
  and translations for inspection.

`PupuCharacter` displays the complete original cutout. Breathing, gentle bounce,
press feedback and edge rotation transform the whole sprite. Mood changes fade
between the five images. Eyes and hands are not drawn on top; independent
blinking and eye tracking are intentionally absent pending matching source frames.
Reduce Motion freezes time animation and disables the mood fade.

The small monochrome title mark remains a simplified procedural brand mark; it is
not used to render the colored desktop pet. The round lowercase wordmark is in
`lib/pupu/pupu_wordmark.dart`, now 44px wide (about 16px high).

## Other assets

- `pupu-icon-source.png`: approved thinking-pose icon composition with a warm
  ivory tile; source presentation margins are excluded from generated icons.
- `pupu-working.png`: separately generated laptop working pose. The supplied
  five-state sheet has no laptop pose; this asset remains distinct and is clipped
  by the existing runtime silhouette to remove residual edge fragments.
- `proposals/2026-11-09-pupu/`: original proposals and prompts; the rejected body
  layer is archived as `superseded-body-layer.png`, not loaded by the app.

The first-round concept art and working asset used built-in imagegen. The five
current desktop states use deterministic original-image slicing, as explicitly
requested by the user, with Pillow/numpy. No AI regeneration was used for them.

## Regeneration and verification

Run `python3 tool/cut_character_sprites.py` to export the five transparent cutouts.
Run `scripts/flutterw test --no-pub tool/generate_app_icon.dart` to regenerate all
seven macOS PNG sizes, PWA/home-screen PNGs and favicon PNG/ICO. The web avatar is
a copy of the original thinking-state cutout, matching the desktop.

Run `scripts/flutterw test --no-pub tool/render_brand.dart` for
`.dev/qa/brand-refresh.png` (all states on light/dark surfaces) and
`.dev/qa/pupu-expanded-brand.png` (expanded-window fixture).
These use offline preview data and never connect to the user's running Pupu.

Changing sources does not activate a new running version. The user's Pupu and
backend must not be restarted while they are busy. Existing compiled output may
predate the latest source edits until explicitly rebuilt.
