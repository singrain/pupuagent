# Pupu interface language

Pupu is the expressive center of the product. The surrounding interface stays
quiet, readable and predictable so that the character and conversation carry
the personality.

## Hierarchy and layout

- Use white and cool neutral surfaces. Blue is reserved for actions, focus and
  meaningful state; avoid a blue panel behind every control.
- Use one page title (22), section titles (13), body text (13; chat 14), supporting
  text (12) and metadata (11). Keep chat line height generous without inflating
  form labels. Use system typography and the existing CJK fallbacks.
- Build spacing from 4, 8, 12, 16, 24 and 32. Increase space between groups rather
  than putting every row into a separate card.
- Management pages use the same header, section labels, white grouped surfaces
  and compact rows. Descriptions are secondary; full permission and destructive
  action explanations remain available at the decision point.
- Limit reading width. In expanded chat, user messages remain right aligned,
  replies remain left aligned, and the character stays at the lower right.
  There is no new title bar. Small chat keeps its compact floating silhouette.

## Components

`lib/ui/pupu_ui.dart` owns colors, typography, state overlays, page headers,
section labels, grouped panels, rounded navigation, hints and input surfaces.
Use `PupuIcon` line drawings for icons rather than mixing icon font families.
Control radii are 10, grouped panels 14, chat bubbles 16 and floating shells 22.
The input surface has a quiet focus halo and the send button remains dark in
both window modes.

A list row and a settings control share the same rounded hover vocabulary.
Hover must not move content. Focus is visible. Disabled controls preserve their
geometry and remain distinguishable from enabled controls. Transitions are
short and respect reduced-motion preferences.

## Ability Center

Group everyday companionship separately from computer/work abilities. Use
purpose-specific icons and compact switches. Repeated builtin-source labels and
routine permission disclaimers do not need to occupy every row: the page intro
states the rule, and the confirmation retains the complete impact. Long row
summaries use two lines with the full explanation in a tooltip. Unclassified
future capabilities remain visible in the additional-abilities group.

Remote connection configuration is a separate, folded section. It is not an
ability switch and is never enabled as a side effect of a visual change.

## Web and acceptance

The paired web client uses the same visual palette and group structure. Its
header may wrap on a phone; the conversation fills the remaining viewport
rather than assuming a fixed header height. Dialogs and code/table content
scroll within their bounds.

Review real-font screenshots at narrow and wide sizes, including chat, capability
management and settings. Visual previews use synthetic data. Verify draft
retention, selections, navigation, confirmation and running-task states after
layout changes; a screenshot alone is not behavior acceptance. Do not alter
permissions, model routing, task state or stored user data to produce a preview.

## Management navigation

An ability page opened from Settings returns to Settings; the same page opened
from chat returns to chat. Its permission, memory and task children return to
the ability page before returning to its parent. Deep permission links identify
the requested section and scroll only after native permission lists have loaded.
Settings exposes remote access as a navigation link, while the Ability Center
owns the only connection form. Saved grants show bounded summaries; full scopes
and revocation remain in explicit details. Long lists can be expanded without
removing entries or changing the underlying authorization.
