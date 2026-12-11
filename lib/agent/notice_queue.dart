import 'companion_harness.dart';

/// 待确认通知的队列。
///
/// 这个窗口的正常用法是人在电脑前：弹一条、点掉、继续。但一台不常用的机器上，
/// 用户只通过远程方式聊天，人不在，一条也点不掉，队列就一直长——所以要有个天花板。
///
/// 超过上限时挤掉**最旧**的，不是最新的。理由：越晚到的越可能跟用户当下在做的事
/// 有关，而更早的那些已经等了一段时间，用户多半已经通过别的途径知道了。
///
/// 挤掉不影响记录：任务本身会归档到 `tasks-archive.json`，到任务列表里仍然看得到。
/// 挤掉的只是“现在跳出来挡在面前”这件事，所以这里只计数，不留内容。
class NoticeQueue {
  NoticeQueue({this.limit = defaultLimit})
    : assert(limit > 0, '上限至少得是 1');

  static const defaultLimit = 3;

  final int limit;
  final List<CompanionNotice> _items = [];
  int _overflowed = 0;

  /// 已经放过、又被挤掉的条数。界面用它告诉用户“剩下的去任务列表看”。
  int get overflowed => _overflowed;

  bool get isEmpty => _items.isEmpty;

  int get length => _items.length;

  /// 队列头，也就是界面上正在显示的那条。
  CompanionNotice? get first => _items.isEmpty ? null : _items.first;

  List<CompanionNotice> get items => List.unmodifiable(_items);

  /// 加一条。返回是否真的加进去了。
  ///
  /// 同一个 id 重复到达时不做任何事并返回 false——重连、重放、同一件事被
  /// 前后两轮都报一遍，都会走到这里，不能让它占两个位置。
  bool add(CompanionNotice notice) {
    if (_items.any((item) => item.id == notice.id)) return false;
    _items.add(notice);
    while (_items.length > limit) {
      _items.removeAt(0);
      _overflowed += 1;
    }
    return true;
  }

  /// 确认掉队头那条。
  void removeFirst() {
    if (_items.isNotEmpty) _items.removeAt(0);
  }

  /// 清空队列，并把“挤掉过几条”的计数一起归零。
  ///
  /// 计数归零是因为它描述的是“当前这些正在排队的里面有多少被挤走了”；
  /// 队列都清空了，这个数字就没有指向了，留着下一次弹出来会莫名其妙。
  void clear() {
    _items.clear();
    _overflowed = 0;
  }
}
