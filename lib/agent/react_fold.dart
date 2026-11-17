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

/// 刚贴过这个表情，模型又把同一个表情写成了正文。
///
/// 顺序可能反过来：工具先执行、那一句话才落盘。贴的那一刻线程里还没有气泡可收，
/// 于是它随后作为一条「Pupu + 表情」冒出来，同一个回应出现两遍。
/// 只认一模一样的那一个，也不妨碍真只回一个表情的情形（那时上一条没有 react）。
bool isReactionEcho(List<CompanionMessage> thread, String text) {
  if (!isEmojiOnlyReply(text)) return false;
  final trimmed = text.trim();
  for (var i = thread.length - 1; i >= 0; i--) {
    if (thread[i].role != 'user') continue;
    return (thread[i].react?.emoji ?? '').trim() == trimmed;
  }
  return false;
}
