import 'dart:math' as math;

import 'package:flutter/painting.dart';

import '../agent/companion_harness.dart';

/// Small, bounded motions with quiet pauses. Time is supplied by the shared
/// clock; this adds no timers, tickers, backend calls or moving hit targets.
class PupuMotion {
  const PupuMotion({
    required this.scaleX,
    required this.scaleY,
    required this.lift,
    required this.lean,
    required this.eyes,
    required this.blink,
    required this.typing,
    this.yawn = 0,
  });
  final double scaleX, scaleY, lift, lean, blink, typing, yawn;
  final Offset eyes;

  static double _window(double t, double start, double duration) {
    if (t < start || t >= start + duration) return 0;
    return math.sin((t - start) / duration * math.pi);
  }

  static PupuMotion sample({
    required double time,
    required PupuMood mood,
    Offset gaze = Offset.zero,
    double attention = 0,
    double press = 0,
    double clickAge = double.infinity,
    double happyAge = double.infinity,
    bool reduced = false,
    double quiet = 0,
    double wakeAge = double.infinity,
    Offset drag = Offset.zero,
    Offset? body,
  }) {
    final p = press.clamp(0.0, 1.0);
    if (reduced) {
      return PupuMotion(
        scaleX: 1 + p * .025,
        scaleY: 1 - p * .02,
        lift: 0,
        lean: 0,
        eyes: Offset.zero,
        blink: 0,
        typing: 0,
      );
    }
    final t = math.max(0.0, time);
    final asleep = mood == PupuMood.sleep;
    final breathing = math.sin(t * (asleep ? 1.05 : 1.55)) * .009;
    // Uneven blink spacing, including one occasional double blink.
    final phase = t % 31.7;
    var blink = 0.0;
    if (!asleep && mood != PupuMood.happy) {
      for (final start in [3.4, 8.9, 9.19, 15.7, 23.4, 29.5]) {
        blink = math.max(blink, _window(phase, start, .20));
      }
    }
    // Heavy eyelids before drifting off, then a single stretch on waking.
    final yawn = _window(quiet, 86, 2.8);
    final stretch = _window(wakeAge, 0, .68);

    final wander = t % 23.3;
    final glance = Offset(
      _window(wander, 6.0, 1.9) * 3.6 - _window(wander, 17.1, 2.1) * 3.0,
      -_window(wander, 12.0, 1.6) * 1.8,
    );
    final target = gaze / math.max(1.0, gaze.distance);
    final a = attention.clamp(0.0, 1.0);
    final eyeLook = asleep
        ? Offset.zero
        : Offset.lerp(
            mood == PupuMood.think ? const Offset(2.5, -3.5) : glance,
            target * 9,
            a,
          )!;
    // A single damped response after release; never a perpetual happy jump.
    final release = clickAge >= 0 && clickAge < .65
        ? math.sin(clickAge / .65 * math.pi * 2) * math.exp(-clickAge * 5)
        : 0.0;
    final celebration = mood == PupuMood.happy && happyAge < .8
        ? _window(happyAge, 0, .8)
        : 0.0;
    final settle = math.sin(t * .63) * .006;
    final typingPhase = t % 4.7;
    final typing = typingPhase < .70 ? math.sin(typingPhase * 24) : 0.0;
    final lean = (body ?? target).dx * a;
    final landing = _window(clickAge, .15, .26);
    final squash = landing * .06 + yawn * .055 - stretch * .08;
    return PupuMotion(
      scaleX: 1 + squash * .6 - breathing * .45 + p * .045 - release * .025,
      scaleY: 1 - squash + breathing - p * .06 + release * .035,
      lift:
          -a * 1.7 -
          math.max(0, release) * 6 -
          celebration * 5 +
          squash * 34 -
          drag.dy * 3,
      lean: asleep ? 0 : settle + lean * .085 + drag.dx * .14,
      eyes: eyeLook,
      blink: blink,
      typing: typing,
      yawn: yawn,
    );
  }
}
