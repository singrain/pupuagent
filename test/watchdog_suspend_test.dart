import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/connection_watchdog.dart';

// A wall-clock timer fires after a screen lock too, even though the backend was only
// suspended and never went silent. These tests drive the timer for real and the monotonic
// clock by hand, which is exactly the suspend situation.

void main() {
  test('a suspend does not count as a lost connection', () async {
    var now = Duration.zero;
    var lost = 0;
    final watchdog = ConnectionWatchdog(
      () => lost += 1,
      silence: const Duration(milliseconds: 40),
      monotonic: () => now,
    );
    addTearDown(watchdog.dispose);

    watchdog.touch();               // activity seen
    // The machine sleeps: the timer fires, but the monotonic clock never advanced.
    await Future<void>.delayed(const Duration(milliseconds: 90));

    expect(lost, 0, reason: 'a suspended process is not a dead transport');
    expect(watchdog.suspendSwallowed, greaterThanOrEqualTo(1),
        reason: 'the watchdog should recognise and swallow the suspend');
  });

  test('genuine silence still reports a lost connection', () async {
    var now = Duration.zero;
    var lost = 0;
    final watchdog = ConnectionWatchdog(
      () => lost += 1,
      silence: const Duration(milliseconds: 40),
      monotonic: () => now,
    );
    addTearDown(watchdog.dispose);

    watchdog.touch();
    now += const Duration(seconds: 5);   // real time really passed
    await Future<void>.delayed(const Duration(milliseconds: 90));

    expect(lost, 1, reason: 'the existing protection must stay intact');
    expect(watchdog.suspendSwallowed, 0);
  });

  test('the suspend fallback is bounded: a stuck clock still reports a loss', () async {
    var lost = 0;
    final watchdog = ConnectionWatchdog(
      () => lost += 1,
      silence: const Duration(milliseconds: 30),
      // Never advances, as if the clock assumption were wrong on this machine.
      monotonic: () => Duration.zero,
    );
    addTearDown(watchdog.dispose);
    watchdog.touch();
    await Future<void>.delayed(const Duration(milliseconds: 300));

    expect(lost, greaterThanOrEqualTo(1),
        reason: 'the gap check is a fallback and may not hide a real loss indefinitely');
  });

  test('activity keeps it quiet and dispose stops all callbacks', () async {
    var now = Duration.zero;
    var lost = 0;
    final watchdog = ConnectionWatchdog(
      () => lost += 1,
      silence: const Duration(milliseconds: 40),
      monotonic: () => now,
    );

    for (var i = 0; i < 3; i++) {
      now += const Duration(milliseconds: 20);
      watchdog.touch();
      await Future<void>.delayed(const Duration(milliseconds: 25));
    }
    expect(lost, 0, reason: 'steady heartbeats never trip it');

    watchdog.dispose();
    now += const Duration(seconds: 10);
    await Future<void>.delayed(const Duration(milliseconds: 90));
    expect(lost, 0, reason: 'after dispose nothing may fire, even on wake');
  });
}
