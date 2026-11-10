# Pupu natural-arm identity

Approved by the user on 2026-11-10. Implementation is on `main`.

## Character

The active master is `pupu-source/master-idle-wave.png`, also exported as
`pupu-approved-reference.png`. Use its broad rounded sky-blue body, small navy
facial features, soft matte volume and short tapered flippers. A raised arm grows
continuously from the flank with gentle shading. A separate oval palm/socket or
sharp shoulder cut is outside this design.

The idle and happy source poses come directly from the approved board. Listen,
think, sleep and working art were generated against that same reference using the
built-in imagegen tool. Source art and `source-config.json` live in `pupu-source/`.
Exact prompts are in
`proposals/2026-11-10-natural-arms/pose-generation-prompts.json` and the proposal
README. Earlier proposals are historical references, not active runtime artwork.

## Export and rendering

Run `python3 tool/cut_character_sprites.py` (Pillow, numpy, contourpy).

- Each pose is registered on a 480×360 frame with a common visible extent and foot
  baseline. This normalizes source framing/proportions for stable state changes.
- Photo-board ground shadows are excluded, rather than retained as a second base
  lip. Source rendering supplies the arm/body attachment and material shading.
- Faces and protected interior pixels retain their normalized source artwork.
- `contours.json` stores smooth native cubic contours and per-frame facial/inner
  landmarks. No old-pose hand patches, fixed old eye coordinates or special
  shoulder masks are used.
- `*-texture.png` supplies opaque color bleed behind the native anti-aliased clip.
  The screen-scale curve defines the edge during scaling/rotation.
- Normal transparent PNGs use 8× contour coverage for cold-load fallback, web
  avatars and derivatives. `source-map.json` records the exact input and crop.
- Working uses the same registered asset/contour renderer as the five moods;
  there is no old manually clipped laptop sprite or special scale multiplier.

`PupuArtwork` decodes/caches images and metadata once per app lifetime.
`PupuCharacter` retains quiet breathing, irregular blinking, short glances,
pointer attention, press/release response and a single completion bounce.
Working types in short bursts with pauses. Reduce Motion freezes time-driven
movement and eyes while retaining immediate press feedback. No timers/backend
work or moving hit targets are added.

## Brand surfaces

`tool/generate_app_icon.dart` derives all seven macOS icon sizes and the web/PWA
icons from the active thinking sprite, on a warm ivory tile. It exports the 1024px
master as `pupu-icon-source.png`. The web avatar uses the same thinking cutout.
`pupu-working.png` is an exported compatibility copy of `pupu-states/working.png`.
The runtime loads the registered family from `pupu-states/`.

The expanded-window header retains its simplified monochrome character mark and
rounded lowercase `pupu_wordmark.dart` lettering at 44px width, as approved after
the user's size refinements. Ordinary app typography is unchanged.

## Validation and activation boundary

`test/pupu_contour_test.dart` checks all six native contours at ordinary/Retina
sizes, their closed geometry, facial/foreground landmarks, transparent corners
and fractional edge coverage. Existing window, island and work-pose tests cover
integration; motion tests cover bounded movement and Reduce Motion.

`tool/render_brand.dart` exports light/dark and small-size fixture previews plus
the expanded window. `tool/render_character_motion.dart` exports the real widget
at 20fps through idle, attention, click/release, thinking, working and completion.
These use offline preview data and never connect to the running Pupu backend.

Builds for this change go to `.dev/brand-build/Products/Release/pupu.app` on the
external drive. Compiling/bundling does not activate that version. Do not restart
or replace the user's running Pupu or its backend while it is working.
