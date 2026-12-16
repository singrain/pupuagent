import 'companion_harness.dart';

/// Queue of notices waiting for confirmation.
///
/// Normally someone is at the machine: popup, acknowledge, carry on. On a rarely
/// used machine nobody clicks them away, so the queue has a ceiling.
///
/// Over the cap, drop the **oldest**, not the newest: newer ones are likelier to
/// concern what the user is doing now.
///
/// Dropping keeps the record (tasks archive to tasks-archive.json); only the popup
/// is dropped, so only a count is kept.
class NoticeQueue {
  NoticeQueue({this.limit = defaultLimit})
    : assert(limit > 0, '上限至少得是 1');

  static const defaultLimit = 3;

  final int limit;
  final List<CompanionNotice> _items = [];
  int _overflowed = 0;

  /// How many were dropped; the UI points users to the task list.
  int get overflowed => _overflowed;

  bool get isEmpty => _items.isEmpty;

  int get length => _items.length;

  /// Queue head — the one shown in the UI.
  CompanionNotice? get first => _items.isEmpty ? null : _items.first;

  List<CompanionNotice> get items => List.unmodifiable(_items);

  /// Push one; true if added.
  ///
  /// A duplicate id is ignored (false) — reconnects and replays must not take two slots.
  bool add(CompanionNotice notice) {
    if (_items.any((item) => item.id == notice.id)) return false;
    _items.add(notice);
    while (_items.length > limit) {
      _items.removeAt(0);
      _overflowed += 1;
    }
    return true;
  }

  /// Acknowledge the head.
  void removeFirst() {
    if (_items.isNotEmpty) _items.removeAt(0);
  }

  /// Clear the queue and reset the dropped count — it describes the current queue,
  ///
  /// so an empty queue has nothing to count.
  void clear() {
    _items.clear();
    _overflowed = 0;
  }
}
