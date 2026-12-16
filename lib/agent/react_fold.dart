import 'companion_harness.dart';
import 'emoji_only.dart';

/// Fold a just-attached reaction into the message stream.
///
/// A reaction belongs under your message; the model sometimes also writes the emoji as
/// the reply. Same rule as history: hang it on the last user message and drop an
/// immediately following emoji-only bubble.
///
/// Only emoji-only replies; text replies stay. Without a user message, return unchanged.
List<CompanionMessage> foldReaction(
  List<CompanionMessage> thread,
  CompanionReact react,
) {
  var target = -1;
  for (var i = thread.length - 1; i >= 0; i--) {
    if (thread[i].role != 'user') continue;
    target = i;
    break;
  }
  if (target < 0) return thread;
  final next = [...thread];
  for (var i = next.length - 1; i > target; i--) {
    if (!isEmojiOnlyReply(next[i].text)) break;
    next.removeAt(i);
  }
  next[target] = next[target].withReact(react);
  return next;
}

/// The same emoji just reacted, then written as the reply.
///
/// Order may reverse: the tool runs before the sentence is stored, so it appears later as
/// a Pupu bubble. Match only the identical emoji, and only when the previous message had a reaction.
bool isReactionEcho(List<CompanionMessage> thread, String text) {
  if (!isEmojiOnlyReply(text)) return false;
  final trimmed = text.trim();
  for (var i = thread.length - 1; i >= 0; i--) {
    if (thread[i].role != 'user') continue;
    return (thread[i].react?.emoji ?? '').trim() == trimmed;
  }
  return false;
}
