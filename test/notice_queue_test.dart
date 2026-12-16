import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/notice_queue.dart';

/// The notice queue cap.
///
/// On a rarely used machine nobody clicks notices away, so the queue needs a ceiling.
///
/// Tests the real NoticeQueue, not a copy — the previous test copied the rules and
/// stayed green regardless.

CompanionNotice notice(String id) => CompanionNotice(
  id: id,
  kind: 'reminder',
  title: '提醒 $id',
  text: '',
);

void main() {
  test('没超过上限时一条都不挤', () {
    final queue = NoticeQueue();
    for (final id in ['a', 'b', 'c']) {
      expect(queue.add(notice(id)), isTrue);
    }
    expect(queue.items.map((n) => n.id), ['a', 'b', 'c']);
    expect(queue.overflowed, 0);
  });

  test('超过上限时挤掉最旧的，新的留下', () {
    final queue = NoticeQueue();
    for (final id in ['a', 'b', 'c', 'd']) {
      queue.add(notice(id));
    }
    // The fourth arrives: the oldest a is pushed out.
    expect(queue.items.map((n) => n.id), ['b', 'c', 'd']);
    expect(queue.overflowed, 1);
  });

  test('连着来五十条也只有三条在等，其余全部计入挤掉', () {
    final queue = NoticeQueue();
    for (var i = 0; i < 50; i += 1) {
      queue.add(notice('n$i'));
    }
    expect(queue.length, 3);
    expect(queue.items.map((n) => n.id), ['n47', 'n48', 'n49']);
    expect(queue.overflowed, 47);
  });

  test('同一个 id 重复到达不占两个位置', () {
    final queue = NoticeQueue();
    expect(queue.add(notice('a')), isTrue);
    expect(queue.add(notice('a')), isFalse);
    expect(queue.add(notice('a')), isFalse);
    expect(queue.length, 1);
    expect(queue.overflowed, 0);
  });

  test('被挤掉的 id 再到达时仍然能进来', () {
    final queue = NoticeQueue();
    for (final id in ['a', 'b', 'c', 'd']) {
      queue.add(notice(id));
    }
    expect(queue.items.map((n) => n.id), ['b', 'c', 'd']);
    // a was dropped but is not read; a new arrival should show normally.
    expect(queue.add(notice('a')), isTrue);
    expect(queue.items.map((n) => n.id), ['c', 'd', 'a']);
  });

  test('确认掉队头后让出位置，不再挤', () {
    final queue = NoticeQueue();
    for (final id in ['a', 'b', 'c']) {
      queue.add(notice(id));
    }
    queue.removeFirst();
    queue.add(notice('d'));
    // Someone acknowledged a, so d needs to push nobody out.
    expect(queue.items.map((n) => n.id), ['b', 'c', 'd']);
    expect(queue.overflowed, 0);
  });

  test('上限可以调小，规则仍然成立', () {
    final queue = NoticeQueue(limit: 1);
    queue.add(notice('a'));
    queue.add(notice('b'));
    expect(queue.items.map((n) => n.id), ['b']);
    expect(queue.overflowed, 1);
  });

  test('清空之后挤掉计数一起归零', () {
    final queue = NoticeQueue();
    for (final id in ['a', 'b', 'c', 'd', 'e']) {
      queue.add(notice(id));
    }
    expect(queue.overflowed, 2);
    queue.clear();
    expect(queue.isEmpty, isTrue);
    // The count is dropped among the current queue; empty means it points at nothing.
    expect(queue.overflowed, 0);
  });
}
