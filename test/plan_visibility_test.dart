import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

// A plan says what is happening now. When to draw or hide it:
//
// a hours-old finished plan stayed on screen as 0/6 while something else ran.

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
    // Claude Code clears when all done: work finished, stop taking space.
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
    // Old backends lack the field; don't swallow the plan for that.
    final noStamp = _plan(['in_progress']);
    expect(noStamp.isStale, isFalse);
    expect(noStamp.shouldShow(working: false), isTrue);
  });

  test('空清单不显示', () {
    expect(const CompanionPlan('main', []).shouldShow(working: true), isFalse);
  });
}
