import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/notice_queue.dart';

/// 通知队列的上限。
///
/// 背景：这个窗口的正常用法是人在电脑前——弹一条、点掉、继续。但在一台不常用的
/// 机器上，用户只通过远程方式聊天，人不在，一条也点不掉，队列就会一直长。
///
/// 这里测的是真的 `NoticeQueue`，不是另写一份逻辑：上一版测试把入队规则抄了一遍，
/// 测的是抄件，源码怎么改它都是绿的。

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
    // 第四条进来了，最旧的 a 被挤走。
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
    // a 被挤掉了，但它不是“已读”，重新到达应该照常显示。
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
    // 有人点掉了 a，d 进来不需要挤任何人。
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
    // 计数是“当前这批里被挤走了几条”，队列空了它就没有指向了。
    expect(queue.overflowed, 0);
  });
}
