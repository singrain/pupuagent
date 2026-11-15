import 'companion_harness.dart';
import 'emoji_only.dart';

/// 把一个刚贴上的表情落到消息流里。
///
/// 表情是「挂在你说的话下面」的回执，不是一条新消息。但模型有时会在同一轮里既调了
/// react、又把表情写成了正文——那样屏幕上会同时出现一个表情和一条顶着「Pupu」的气泡，
/// 看着像同一个回应说了两遍。这里按回看历史时的同一条规则收口：表情挂到最后一条用户
/// 消息上，紧跟其后的纯表情气泡一律收走。
///
/// 只收「只有表情」的：带字的回复（「好的 👍」）照常显示。没找到用户消息时原样返回，
/// 不凭猜测往别处贴。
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
