# Pupu UI system

This is the implementation contract for desktop and phone web UI. New features reuse the existing primitives before adding local styles. Do not introduce another icon font or a second palette.

## Visual direction

Quiet, clear, friendly. White conversation surfaces, very light neutral panels, soft blue for interaction. The character carries the personality; controls remain simple. Desktop pet and expanded chat share the same typography and interaction states. Decorative character artwork is outside the component palette.

## Tokens

Implementation: `lib/ui/pupu_ui.dart`.

| Role | Desktop size / line height | Use |
| --- | --- | --- |
| Title | 18 / 1.35, semibold | Page title |
| Section | 13 / 1.4, semibold | Settings group, task group |
| Label | 13 / 1.4, medium | Buttons, navigation, field labels |
| Body | 13 / 1.5 | Settings and task text |
| Chat | 14 / 1.65 | Assistant and user messages |
| Hint | 12 / 1.5 | Descriptions and secondary text |
| Caption | 11 / 1.45 | Timestamps, badges |

Use the system font with Chinese system fallback. No 11.5 / 12.5 point intermediate sizes. Code uses a 12 point monospace face. Pairing codes may use 22 point tabular-style digits as a deliberate exception. Phone input and chat text remain at least 16 CSS pixels to preserve readability and avoid automatic input zoom.

Semantic colors: text, secondary, muted, disabled, accent, accentSoft, surface, panel, border, hover, pressed, focus, error/errorSoft, success/successSoft. Avoid literal grey values in feature widgets. Reserve red for failures/destructive actions, green for confirmed success, and blue for actionable or active states. Text labels always accompany status colors.

Spacing follows a 4 point grid: 4 / 8 / 12 / 16 / 24. Panel padding 16, task-card padding 12, settings group gap 16. Field and panel radii 10 and 12; button radius 8. The pet chat shell and conversation bubbles may use larger radii for their distinct roles.

## Shared components

- `PupuTheme.light`: buttons, icon buttons, list rows, chips, fields, selection, tooltips, progress, transient messages.
- `PupuPanel`: bordered Material panel shared by settings groups and task cards. Never place opaque decorated boxes between interactive list rows and their Material surface.
- `PupuHint`: secondary instructions, information, success or recoverable error. Errors appear beside the affected control with a retry action when meaningful. They do not replace chat history.
- `PupuBadge`: task/status label. Unknown states remain explicitly unknown, never converted to success or pending.
- `PupuSelect` / `PupuDisclosure`: settings selectors and collapsed headers share rounded hover boundaries and popup geometry; do not use bare square dropdown ink or Border() expansion shapes.
- `PupuNavigationTile`: session rows and settings use the same padding, 8-point rounded ink shape and hover fill. Other clickable ListTiles inherit the same shape from the theme.
- `PupuQuickAction`: shared compact action chips, including icon, disabled label, hover and pressed states in both window modes.
- `PupuInputSurface`: multiline composer focus and hover border. It observes descendant focus without taking over editing or keyboard handling.
- `PupuIcon`: one rounded 1.65-unit stroke on a 24-unit grid. Typical control size 18, metadata size 14–16. Use tooltips/accessible labels on icon-only actions.
- `MessageMarkdown`: shared message typography, link and code styling for compact and expanded chat.

Standard Flutter controls are adapters to the shared theme. Do not add a per-button hover tint, font size, or focus color. Use local overrides only for semantic variants such as the dark Send button, not a different hover policy.

## Interaction states

| State | Required treatment |
| --- | --- |
| Rest | Stable bounds, readable label, no decorative emphasis |
| Hover | Same neutral 8% overlay for buttons and navigation rows; input border strengthens |
| Pressed | 12% neutral overlay, no layout shift |
| Keyboard focus | Blue focus treatment; composer observes real text focus |
| Disabled | No hover/press feedback; no callback execution; clear muted appearance |
| Selected | Persistent selection fill distinct from temporary hover |
| Loading | Keep the affected section in place; disable duplicate operations only |
| Error | Inline message with concrete next step; preserve user input |
| Success | Brief confirmation or semantic badge; do not announce unverified completion |

Native macOS permission dialogs retain platform styling; their copy should remain clear and specific.

Transitions use approximately 140 ms. Custom focus surfaces respect reduced-motion preferences. Hover must not change padding, font weight, bounds or scroll position. Copy feedback returns to its normal state automatically. Informational transient messages use three seconds; persistent errors remain next to the relevant control until recovery.

## Page boundaries

A task list is not a chat turn: it has its own scroll region, no last-user heading, no composer or chat shortcuts. Returning never cancels a background run or clears a draft. Finished records start folded. Settings use grouped panels with a maximum readable width of 720 points. Manual network setup stays under Advanced; ordinary connection steps remain visible.

## Phone web

`harness/remote-web/style.css` defines corresponding semantic CSS variables and consistent hover/focus/disabled states. Touch controls have a 44 pixel minimum height. The phone can use larger text than desktop while preserving the same hierarchy, palette and corner treatment.

## Verification and maintenance

- Exercise rest, hover, focus, disabled, loading and error states rather than inspecting static screenshots alone.
- Check compact and expanded sizes, long Chinese labels, multiline input, Markdown, task pagination, errors and keyboard actions.
- Keep a renderable component gallery in `test/ui_system_test.dart`; previews are ignored build artifacts, not public source assets.
- Add or update a shared primitive first when a new feature needs a reusable visual state. Document justified exceptions here.
- Styling changes must not change task routing, permissions, session state, cancellation or persistence.
