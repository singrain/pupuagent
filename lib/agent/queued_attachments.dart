import 'companion_harness.dart';

/// 把一批排队消息的附件还回输入框上方的暂存区。
///
/// 排队消息带着附件一起排（见 `_QueuedMessage.attachments`），但把队列退回输入框
/// 的三条路径——回到聊天、编辑一条、停止这一轮——曾经各自只拼 `item.text`，
/// 文字回来了、图却没有。用户看到的是「队伍里那张图凭空没了」，
/// 而它既没发出去，也没留在任何地方。
///
/// 三条路径共用这一段，是为了以后不再出现「补了一处、漏了两处」。
/// 用 [CompanionAttachmentDraft.id] 判重：同一个 draft 对象可能已经在暂存区里，
/// 重复加会让同一条消息看起来贴了两张一样的图。
List<CompanionAttachmentDraft> restoreQueuedAttachments(
  Iterable<CompanionAttachmentDraft> attachments, {
  required Iterable<CompanionAttachmentDraft> into,
}) {
  final known = into.map((draft) => draft.id).toSet();
  final restored = <CompanionAttachmentDraft>[];
  for (final draft in attachments) {
    if (!known.add(draft.id)) continue;
    // 它没发出去过。重新回到「等你按发送」的状态，顺带清掉上一次失败的理由，
    // 否则输入框上方会挂着一条早就不成立的报错。
    draft.status = 'pending';
    draft.reason = null;
    restored.add(draft);
  }
  return restored;
}
