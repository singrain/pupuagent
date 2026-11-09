# Pupu brand assets

Approved by the user on 2026-11-09. Implementation is on `main`.

## Identity

Use the selected thinking pose: wide rounded sky-blue body, a subtle tilt, small navy oval eyes, tiny mouth and a raised cheek hand. No crest, ears, feet, clothing or cheek decoration. The selected image is preserved in `proposals/2026-11-09-pupu/approved-input.png`.

- `pupu-icon-source.png`: approved thinking-pose icon composition with a warm ivory tile. Presentation margins are excluded when generating macOS icons.
- `pupu-body.png`: transparent featureless body layer generated from the selected image. The renderer clips its contour and adds animated eyes, mouth and hands.
- `pupu-working.png`: transparent laptop working pose regenerated from the selected image. The runtime clips the visible silhouette to exclude residual alpha fragments.
- `pupu-approved-reference.png`: approved five-state reference sheet; visual reference only, not a sprite atlas.
- `lib/pupu/pupu_wordmark.dart`: resolution-independent rounded lowercase brand lettering. Ordinary interface text continues to use the existing UI typography.

## Generation

Built-in imagegen was used; no external API/CLI image generation. The original reference, first-round images and full first-round prompts are retained under `proposals/2026-11-09-pupu/`.

Body layer prompt: identity-preserving animation layer derived from the selected Pupu image; retain the wide rounded dome, matte sky-blue volume, pale cyan light at the upper left and soft blue lower body. Remove eyes, mouth and both hands. Upright, featureless, transparent, no floor/shadow/props/text. The renderer adds all live expressions and hands.

Working refinement prompt: preserve the generated working pose, blue colors, navy face, silver laptop and proportions; clean detached bright alpha fragments and white halo; no floor shadow, background, added objects or text. Residual edge noise is excluded by the runtime silhouette clip.

## Regeneration and verification

Run `scripts/flutterw test --no-pub tool/generate_app_icon.dart` to regenerate all seven macOS PNG sizes, the web avatar, PWA/home-screen PNGs and favicon PNG/ICO. All derivatives use the same source, avoiding a separate generation per size.

Run `scripts/flutterw test --no-pub tool/render_brand.dart` for `.dev/qa/brand-refresh.png`: five live moods, working pose, both edge poses, small sizes and wordmarks on light/dark surfaces. These are offline fixture renders, not screenshots of the user's running Pupu.

The desktop character retains breathing, blinking, gaze, press, mood tilt and happy bounce. Reduce Motion freezes the idle time animation. Edge poses reuse the same body layer. The expanded-window brand mark is fixed to the thinking pose and uses the rounded vector wordmark.

Source replacement and compilation do not activate a new running version. This change must not restart the user's Pupu or its backend while it is busy.
