import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

// 清单说的是「现在在做什么」。这条决定什么时候该画、什么时候收起来。
//
// 用户看到过的是反例：一条几个小时前就结束的一条龙，它的清单停在
// 「清单 0/6 · 检查工作区与版本号」，而当时在跑的是另一件完全不同的事。

CompanionPlan _plan(List<String> statuses, {DateTime? at}) => CompanionPlan(
      'main',
      [for (final status in statuses) CompanionPlanStep('步骤 $status', status)],
      updatedAt: at,
    );

void main() {
  test('正在跑的时候一定要显示，哪怕全勾了', () {
    final done = _plan(['completed', 'completed']);
    expect(done.shouldShow(working: true), isTrue);
  });

  test('不在跑且全勾了，就收起来', () {
    // Claude Code 的做法也是全勾即清空：活儿干完了，别继续占地方。
    final done = _plan(['completed', 'completed']);
    expect(done.shouldShow(working: false), isFalse);
  });

  test('不在跑但还有没做完的，留着提醒', () {
    final partial = _plan(['completed', 'in_progress']);
    expect(partial.shouldShow(working: false), isTrue);
  });

  test('几小时前就停住的清单算过期，收起来', () {
    final stale = _plan(
      ['completed', 'in_progress'],
      at: DateTime.now().subtract(const Duration(hours: 3)),
    );
    expect(stale.shouldShow(working: false), isFalse);
  });

  test('刚中断不久的未完成清单仍然显示', () {
    final fresh = _plan(
      ['completed', 'in_progress'],
      at: DateTime.now().subtract(const Duration(minutes: 2)),
    );
    expect(fresh.shouldShow(working: false), isTrue);
  });

  test('没有时间戳就不过期，退回到旧行为', () {
    // 老版本后端不给这个字段，不能因此把清单全吞掉。
    final noStamp = _plan(['in_progress']);
    expect(noStamp.isStale, isFalse);
    expect(noStamp.shouldShow(working: false), isTrue);
  });

  test('空清单不显示', () {
    expect(const CompanionPlan('main', []).shouldShow(working: true), isFalse);
  });
}
