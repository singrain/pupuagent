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

/// 把后端的图补回本地那条刚发出去的消息。
///
/// 这一轮结束时重新读的历史里，后端已经有这条带图的消息了；本地那条还只有文字。
/// 对得上 [id] 的用后端整条替换——后端那份除了图，还带着时间戳，本来就该是权威版本。
/// 对不上（后端还没落盘）就原样留着，不硬凑。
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
  if (byId.isEmpty) return live;
  return [
    for (final message in live)
      if (message.id != null && byId.containsKey(message.id))
        byId[message.id]!
      else
        message,
  ];
}
