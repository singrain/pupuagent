import 'companion_harness.dart';

/// Hydrate a running chat without dropping messages delivered during the read.
/// Stored messages may already include some or all of the visible live tail.
List<CompanionMessage> mergeChatHistory(
  List<CompanionMessage> stored,
  List<CompanionMessage> live,
) {
  // 历史对齐靠 role + text，本来就是这么设计的：本地乐观拼出来的那条，后端落盘之后
  // 文字一模一样，靠这个对上才算「同一条消息」。
  //
  // 但本地那条不带图（附件走的是另一条通道，发出去那一刻消息流里那条还不知道自己
  // 带了图）。所以覆盖的时候不能整条拿本地的换掉后端的，否则一次刷新就把图刷没了
  // ——「图 + 文字」发完看不到图、纯图消息却正常，就是这么来的。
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

/// 把本地正在显示的那一份，跟刚读到的窗口对上。
///
/// 读回来的是这个会话最新的 [stored]；屏幕上那条线索是 [live]，可能比它新（刚发
/// 出去还没落盘、这一轮刚插进来的），也可能比它旧。
///
/// 以前这里只看「本地有没有存储里找不到的 id」：有，就当成本地更新，把整条本地
/// 线索留下来（只往后补卡片和表情）。可本地也可能是更早的那一段——你离开窗口
/// 很久，中间写进了几百条，读回来的窗口已经整体往后挪了。这时候留下来的就是那段
/// 旧对话，最新的整段一条都不在屏幕上；下一次刷新碰巧又正常，看起来像自己好的。
///
/// 所以先找最后一条两边都认得的消息：排在它后面的本地消息才是更新的，前面的那些
/// 是掉在窗口外面的旧条目，不该再占着屏幕。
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
  // 锚点之后存储里已经有的那些，本地很可能还拿着一份不带 id、不带图的旧版
  // （回复刚进屏幕时就是这样的）。同一句话不能因为本地那份没 id 就再显示一次：
  // 留着它，屏幕上就是“一份灰块 + 一份真图”，而且灰块永远不会自己好，
  // 要切会话重读才会消失。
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
  // 如果一条 id == null 的本地气泡（比如上一轮未写盘的报错提示）后面，已经有新一轮对话
  // 在存储里落盘对上了，那它就是上一轮留下的临时提示，不是「刚发出去还没落盘的尾部草稿」。
  // 把它继续放进 tail 会导致每次刷新都把旧报错重新拎到最新回复的最底下。
  var lastSettled = -1;
  for (var i = afterAnchor.length - 1; i >= 0; i--) {
    if (matchesSettled(afterAnchor[i])) {
      lastSettled = i;
      break;
    }
  }
  // 没有共同点的时候，本地那些带 id 的谁都不认识，不能说它更新：只留下还没落盘的。
  final tail = afterAnchor
      .skip(lastSettled + 1)
      .where((m) => anchor >= 0 ? (m.id != null || !matchesSettled(m)) : m.id == null && !matchesSettled(m))
      .toList();
  final orphan = live.where(
    (m) => m.id != null && !storedIds.contains(m.id),
  );
  final fellBehind =
      anchor < 0 || orphan.any((m) => !tail.any((each) => identical(each, m)));
  // 落后了：以存储为准。本地那些「共同点之前」的旧条目一条也不留。
  if (fellBehind) return mergeChatHistory(stored, tail);
  // 共同点之后本地还有东西（刚发出去的、这一轮刚插进来的）：接在后面。
  if (tail.isNotEmpty) return mergeChatHistory(stored, tail);
  if (busy) return mergeChatHistory(stored, live);
  if (orphan.isNotEmpty) return adoptStoredImages(live, stored);
  return stored;
}

/// 把后端比本地多出来的东西补回正在显示的消息流。
///
/// 这一轮结束时重新读的历史里，后端已经有这条带图的消息了；本地那条还只有文字。
/// 对得上 [id] 的用后端整条替换——后端那份除了图，还带着时间戳，本来就该是权威版本。
/// 对不上（后端还没落盘）就原样留着，不硬凑。
///
/// 除了图，选择题卡片和表情也是同一类东西：它们都是后端写下的条目，本地那一轮
/// 从头到尾没见过。以前这里只补图，于是刚发出的卡片要切走再切回来才出现——
/// 明明已经写进会话了，屏幕上却什么都没有。
///
/// 所以本地没有的、带结构化内容的条目，按顺序追加到末尾。只认这几类，别的
/// 一律不补：重读的时机有好几个，凭空多出普通消息比少显示一条更让人摸不着头脑。
///
/// 只按 id 对，不按文字对：排队、重发和重复内容都会让文字撞车，按文字对会认错人。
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

  // 本地乐观插入那条还没有 id（id 要等落盘后才有）。存储里那条就是它本人，
  // 只按 id 比会认不出来，屏幕上就是同一句话出现两次。所以先就地换上带 id 的版本：
  // 位置不变、不多出一行，后面按 id 落位时也就能对上。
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

  // 手上什么都没有的时候这一读就是把整段历史装上：没有可保留的本地内容，
  // 也没有需要按 id 对齐的东西。以前这里也会走下面的「只补卡片」分支，
  // 结果开屏只看得到一叠旧卡片、对话一条都没进来。
  if (live.isEmpty) return stored.where((m) => m.id != null).toList();

  final present = {
    for (final message in merged)
      if (message.id != null) message.id!,
  };
  // 卡片、表情，和我自己发出去的图，都是后端写下的条目，本地那一轮从来没见过它们，
  // 光按图补不够——本地那条消息本来就不带图，「按 id 替换」根本没机会命中。
  // 只认这几类：重读的时机有好几个，凭空多出普通消息比少显示一条更让人迷憨。
  // 助手带的图可以补，用户自己发的图不在这里补：那条本地就有，再补一次就是两句。
  final missing = <String, CompanionMessage>{};
  for (final message in stored) {
    final id = message.id;
    if (id == null || present.contains(id)) continue;
    if (message.choice == null && message.react == null && !(message.role == 'assistant' && message.hasImages)) continue;
    missing[id] = message;
  }
  if (missing.isEmpty) return merged;

  // 位置按存储顺序：卡片后面往往还跟着这一轮的回复，硬拖到末尾顺序就错了。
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
  // 存储里没有的那些（含本地还没拿到 id 的）原样接在后面。
  for (final each in merged) {
    final id = each.id;
    if (id == null || !emitted.contains(id)) result.add(each);
  }
  return result;
}
