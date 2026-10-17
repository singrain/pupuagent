import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/connection_watchdog.dart';

void main() {
  testWidgets(
    'active long tasks survive beyond 100 seconds; actual silence disconnects once',
    (tester) async {
      await tester.pumpWidget(const SizedBox());
      var lost = 0;
      // The widget-test clock advances only timers, so the monotonic clock is supplied
      // here and advanced in step: this test is about real silence, not about suspends.
      var monotonic = Duration.zero;
      final watchdog = ConnectionWatchdog(
        () => lost++,
        monotonic: () => monotonic,
      );
      addTearDown(watchdog.dispose);
      watchdog.touch();
      for (var i = 0; i < 36; i++) {
        await tester.pump(const Duration(seconds: 10));
        monotonic += const Duration(seconds: 10);
        watchdog.touch();
      }
      expect(lost, 0);
      monotonic += const Duration(seconds: 46);
      await tester.pump(const Duration(seconds: 46));
      expect(lost, 1);
      await tester.pump(const Duration(seconds: 60));
      expect(lost, 1);
    },
  );
}
