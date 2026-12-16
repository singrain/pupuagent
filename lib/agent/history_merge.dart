import 'companion_harness.dart';

/// Hydrate a running chat without dropping messages delivered during the read.
/// Stored messages may already include some or all of the visible live tail.
List<CompanionMessage> mergeChatHistory(
  List<CompanionMessage> stored,
  List<CompanionMessage> live,
) {
  // History matching has always been by role + text: the optimistic local message and
  // the stored copy match on identical text.
  //
  // But the local one has no images yet (attachments travel another channel). So a refresh
  // must not replace the stored one wholesale with the local copy, or the images vanish.
  var overlap = 0;
  for (var start = 0; start < stored.length; start++) {
    var matched = 0;
    while (start + matched < stored.length &&
        matched < live.length &&
        stored[start + matched].role == live[matched].role &&
        stored[start + matched].text == live[matched].text) {
      matched++;
    }
    if (matched == live.length) return stored;
    if (start + matched == stored.length && matched > overlap) {
      overlap = matched;
    }
  }
  return [...stored, ...live.skip(overlap)];
}

/// Align what is on screen (live) with the freshly read window (stored).
///
/// stored is the latest window; live may be newer (just sent, just inserted) or older.
///
/// It used to check does live have ids not in stored: if yes, live wins wholesale.
/// But live may be the older segment; after hundreds of new messages the window moved on.
///
/// So find the last message both know: live entries after it are newer; earlier ones fell out of the window.
List<CompanionMessage> alignThread(
  List<CompanionMessage> live,
  List<CompanionMessage> stored, {
  required bool busy,
}) {
  if (stored.isEmpty) return live;
  if (live.isEmpty) return stored;
  final storedIds = {
    for (final message in stored)
      if (message.id != null) message.id!,
  };
  var anchor = -1;
  var anchorInStored = -1;
  for (var i = live.length - 1; i >= 0; i--) {
    final id = live[i].id;
    if (id != null && storedIds.contains(id)) {
      anchor = i;
      anchorInStored = stored.indexWhere((each) => each.id == id);
      break;
    }
  }
  // After the anchor, stored already has what live may still hold an id-less old copy of.
  // Keeping it shows a grey block beside the real image that never heals by itself.
  final settled = anchorInStored >= 0
      ? stored.skip(anchorInStored + 1).toList()
      : const <CompanionMessage>[];
  bool matchesSettled(CompanionMessage message) =>
      (message.id != null && storedIds.contains(message.id)) ||
      settled.any(
        (each) => each.role == message.role && each.text == message.text,
      );
  final afterAnchor =
      anchor < 0 ? live : live.skip(anchor + 1).toList();
  // If a null-id local bubble (an error note from the last turn) is followed by a newer
  // turn already in stored, it is stale — keeping it in tail re-floats the old error each refresh.
  var lastSettled = -1;
  for (var i = afterAnchor.length - 1; i >= 0; i--) {
    if (matchesSettled(afterAnchor[i])) {
      lastSettled = i;
      break;
    }
  }
  // No common ground: id-carrying live entries are not newer; keep only the unstored tail.
  final tail = afterAnchor
      .skip(lastSettled + 1)
      .where((m) => anchor >= 0 ? (m.id != null || !matchesSettled(m)) : m.id == null && !matchesSettled(m))
      .toList();
  final orphan = live.where(
    (m) => m.id != null && !storedIds.contains(m.id),
  );
  final fellBehind =
      anchor < 0 || orphan.any((m) => !tail.any((each) => identical(each, m)));
  // Behind: stored wins; live entries before the anchor are dropped.
  if (fellBehind) return mergeChatHistory(stored, tail);
  // Live entries after the anchor (just sent, just inserted) are appended.
  if (tail.isNotEmpty) return mergeChatHistory(stored, tail);
  if (busy) return mergeChatHistory(stored, live);
  if (orphan.isNotEmpty) return adoptStoredImages(live, stored);
  return stored;
}

/// Append what the backend has and live lacks.
///
/// The re-read at turn end has the stored message with images while live has text only.
/// Matching [id] replaces the whole entry; unmatched (not stored yet) stays as-is.
///
/// Choice cards and reactions are the same: backend-written entries the local turn never
/// saw. Only images were patched, so fresh cards appeared only after switching away.
///
/// So append structured entries live lacks, in order; only these kinds — extra plain
/// messages would confuse more than a missing one.
///
/// Match by id only, never by text: queueing, resends and duplicates collide on text.
List<CompanionMessage> adoptStoredImages(
  List<CompanionMessage> live,
  List<CompanionMessage> stored,
) {
  final byId = <String, CompanionMessage>{};
  for (final message in stored) {
    final id = message.id;
    if (id != null && message.hasImages) byId[id] = message;
  }
  final merged = [
    for (final message in live)
      if (message.id != null && byId.containsKey(message.id))
        byId[message.id]!
      else
        message,
  ];

  // The optimistic local entry has no id yet; by id alone it would duplicate the stored
  // one. Swap in the id-carrying version in place first, then id matching works.
  for (var i = 0; i < merged.length; i++) {
    final each = merged[i];
    if (each.id != null) continue;
    for (final message in stored) {
      final id = message.id;
      if (id == null) continue;
      if (message.role != each.role || message.text != each.text) continue;
      merged[i] = message;
      break;
    }
  }

  // With nothing local there is nothing to keep or align: this read is the whole history.
  // It used to fall into the patch-cards branch and show only a stack of old cards.
  if (live.isEmpty) return stored.where((m) => m.id != null).toList();

  final present = {
    for (final message in merged)
      if (message.id != null) message.id!,
  };
  // Cards, reactions and my own images are backend-written entries the local turn never saw.
  // Only these kinds; assistant images may be patched, user images are local already.
  final missing = <String, CompanionMessage>{};
  for (final message in stored) {
    final id = message.id;
    if (id == null || present.contains(id)) continue;
    if (message.choice == null && message.react == null && !(message.role == 'assistant' && message.hasImages)) continue;
    missing[id] = message;
  }
  if (missing.isEmpty) return merged;

  // Position follows stored order: a card is usually followed by the reply.
  final result = <CompanionMessage>[];
  final emitted = <String>{};
  for (final message in stored) {
    final id = message.id;
    if (id == null) continue;
    final extra = missing[id];
    if (extra != null) {
      result.add(extra);
      emitted.add(id);
    }
    if (emitted.contains(id)) continue;
    for (final each in merged) {
      if (each.id == id) {
        result.add(each);
        emitted.add(id);
        break;
      }
    }
  }
  // Entries not in stored (including local ones without an id) follow as-is.
  for (final each in merged) {
    final id = each.id;
    if (id == null || !emitted.contains(id)) result.add(each);
  }
  return result;
}
