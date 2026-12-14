import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/pupu/pupu_character.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_motion.dart';

void main() {
  test(
    'long idle has blinks, long open-eye pauses and bounded quiet movement',
    () {
      var closed = 0, open = 0;
      for (var frame = 0; frame < 3600; frame++) {
        final motion = PupuMotion.sample(time: frame / 60, mood: PupuMood.idle);
        if (motion.blink > .8) closed++;
        if (motion.blink == 0) open++;
        expect(motion.scaleX, inInclusiveRange(.98, 1.02));
        expect(motion.scaleY, inInclusiveRange(.98, 1.02));
        expect(motion.lean.abs(), lessThan(.01));
      }
      expect(closed, greaterThan(0));
      expect(open, greaterThan(3300));
    },
  );
  test('reduced motion freezes time, eyes and rebound while retaining press feedback', () {
    for (final t in [0.0, 3.5, 9.3, 120.0]) {
      final motion = PupuMotion.sample(
        time: t,
        mood: PupuMood.idle,
        gaze: const Offset(1, -1),
        attention: 1,
        clickAge: .1,
        reduced: true,
      );
      expect(motion.scaleX, 1);
      expect(motion.scaleY, 1);
      expect(motion.eyes, Offset.zero);
      expect(motion.blink, 0);
      expect(motion.lift, 0);
      expect(motion.lean, 0);
    }
    expect(
      PupuMotion.sample(
        time: 0,
        mood: PupuMood.idle,
        reduced: true,
        press: 1,
      ).scaleY,
      lessThan(1),
    );
  });
  test(
    'click release settles, happy jump finishes, closed-eye moods do not blink',
    () {
      final response = PupuMotion.sample(
        time: 2,
        mood: PupuMood.idle,
        clickAge: .1,
      );
      expect(response.lift, lessThan(0));
      expect(
        PupuMotion.sample(time: 2, mood: PupuMood.idle, clickAge: 1).lift,
        0,
      );
      expect(
        PupuMotion.sample(time: 2, mood: PupuMood.happy, happyAge: 4).lift,
        0,
      );
      for (final mood in [PupuMood.happy, PupuMood.sleep]) {
        expect(PupuMotion.sample(time: 3.5, mood: mood).blink, 0);
      }
    },
  );
  test('attention follows the pointer without unbounded movement', () {
    final motion = PupuMotion.sample(
      time: 1,
      mood: PupuMood.idle,
      gaze: const Offset(100, -100),
      attention: 1,
    );
    expect(motion.eyes.dx, greaterThan(0));
    expect(motion.eyes.dy, lessThan(0));
    expect(motion.eyes.distance, lessThan(10));
    expect(motion.lift.abs(), lessThan(2));
  });
  testWidgets('dozing is visual only and wakes for activity across midnight', (
    tester,
  ) async {
    Future<void> frame(
      double t, {
      bool listening = false,
      bool island = false,
      bool reduced = false,
      Offset gaze = Offset.zero,
    }) async {
      await tester.pumpWidget(
        MediaQuery(
          data: MediaQueryData(disableAnimations: reduced),
          child: Center(
            child: PupuCharacter(
              size: const Size(120, 108),
              time: t,
              mood: PupuMood.idle,
              canDoze: true,
              listening: listening,
              island: island,
              gaze: gaze,
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 200));
    }

    final asleep = find.byKey(const ValueKey('pupu-state-sleep'));
    await frame(86395);
    await frame(1);
    expect(asleep, findsNothing);
    await frame(88);
    expect(asleep, findsOneWidget);
    await frame(89, gaze: const Offset(1, 0));
    expect(asleep, findsNothing);
    await frame(181, listening: true);
    expect(find.byKey(const ValueKey('pupu-state-listen')), findsOneWidget);
    await frame(300, island: true);
    expect(asleep, findsNothing);
    await frame(400, reduced: true);
    expect(asleep, findsNothing);
  });

  test('drag follows direction and reduced motion suppresses inertia', () {
    PupuMotion sample(double dx, {bool reduced = false}) => PupuMotion.sample(
      time: 0,
      mood: PupuMood.idle,
      drag: Offset(dx, 1),
      reduced: reduced,
    );
    expect(sample(-1).lean, lessThan(0));
    expect(sample(1).lean, greaterThan(0));
    expect(sample(1, reduced: true).lean, 0);
    expect(sample(1, reduced: true).lift, 0);
  });
}
