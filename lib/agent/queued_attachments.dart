import 'companion_harness.dart';

/// Return queued messages' attachments to the composer's staging area.
///
/// Queued messages carry attachments, but the three paths back (to chat, edit one,
/// stop this turn) used to rebuild text only: images vanished silently.
///
/// One shared helper so a future fourth path can't miss it. Dedupe by
/// CompanionAttachmentDraft.id: the same draft may already be staged.
List<CompanionAttachmentDraft> restoreQueuedAttachments(
  Iterable<CompanionAttachmentDraft> attachments, {
  required Iterable<CompanionAttachmentDraft> into,
}) {
  final known = into.map((draft) => draft.id).toSet();
  final restored = <CompanionAttachmentDraft>[];
  for (final draft in attachments) {
    if (!known.add(draft.id)) continue;
    // It was never sent: back to waiting-for-send, clearing the last failure
    // reason.
    draft.status = 'pending';
    draft.reason = null;
    restored.add(draft);
  }
  return restored;
}
