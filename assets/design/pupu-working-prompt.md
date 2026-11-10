# Pupu working asset / natural-arm family

Current source: `pupu-source/working-source.png`, generated with built-in imagegen
against the approved `pupu-source/master-idle-wave.png` identity. The exact prompt
is recorded in
`proposals/2026-11-10-natural-arms/pose-generation-prompts.json`.

The short continuous flippers rest naturally at the low silver laptop. No
separate oval palms, socket seams, fingers, logos or extra accessories.

`tool/cut_character_sprites.py` exports `pupu-states/working.png`, its opaque
texture, native contour and facial landmarks on the same frame as all five moods.
`pupu-working.png` is a compatibility export; the live renderer uses the registered
family, not a hand-tuned clip/scale. See BRAND.md for regeneration and validation.
