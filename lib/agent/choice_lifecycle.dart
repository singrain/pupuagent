import 'companion_harness.dart';

/// 历史里哪些卡片已经翻篇，不该再显示成“还能点”。
///
/// 一张卡只属于它那一轮。用户又发了话，就等于他用别的话走过去了——哪怕他没点选项，
/// 那张卡也不该继续挂在那里等一个不会来的回答。
///
/// 判断只能靠位置，不能靠记忆：“已经答过”这件事只存在内存里，重启就没了。重新读回
/// 历史时，几轮前的旧问题会整整齐齐地重新变得可点，看着像是刚问的。所以规则是：
/// 最新一条用户消息之前的卡，都算过去了；那条之后的才可能还在等人。
Set<String> staleChoiceIds(List<CompanionMessage> thread) {
  var latestUser = -1;
  for (var index = 0; index < thread.length; index += 1) {
    if (thread[index].role == 'user') latestUser = index;
  }
  return {
    for (var index = 0; index < latestUser; index += 1)
      if (thread[index].choice != null && thread[index].id != null)
        thread[index].id!,
  };
}
