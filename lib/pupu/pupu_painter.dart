import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import 'pupu_artwork.dart';

class PupuPainter extends CustomPainter {
  PupuPainter({
    required this.time,
    required this.mood,
    required this.gaze,
    required this.press,
    this.dockSide,
    this.tint,
    this.bodyImage,
  });
  final double time;
  final PupuMood mood;
  final Offset gaze;
  final double press;
  final String? dockSide;

  /// 单色模式：用一个颜色代替青色渐变和深蓝墨色，给标题栏这种小尺寸、要跟文字同色系的场合用。
  final Color? tint;
  final ui.Image? bodyImage;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 200, size.height / 180);
    if (dockSide != null) {
      _paintPeek(canvas);
      canvas.restore();
      return;
    }
    final breath = math.sin(time * 2.1);
    final happy = mood == PupuMood.happy;
    final asleep = mood == PupuMood.sleep;
    final bounce = happy ? math.sin(time * 7).abs() * 7 : 0.0;
    final shadow = Paint()
      ..color = const Color(0xFF192E47).withValues(alpha: 0.10)
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5);
    canvas.drawOval(
      Rect.fromCenter(
        center: const Offset(100, 164),
        width: 114 - bounce,
        height: 10,
      ),
      shadow,
    );
    canvas.translate(100, 157 - bounce);
    canvas.rotate(
      mood == PupuMood.listen
          ? -0.10
          : mood == PupuMood.think
          ? -0.13
          : 0,
    );
    canvas.scale(
      1 + press * 0.07 - breath * 0.006,
      1 - press * 0.1 + breath * 0.012,
    );
    canvas.translate(-100, -157);
    final bodyPaint = Paint()
      ..shader = tint == null
          ? const RadialGradient(
              center: Alignment(-0.35, -0.85),
              radius: 1.1,
              colors: [
                Color(0xFFB8EEFF),
                Color(0xFF96DCFC),
                Color(0xFF76C7F7),
                Color(0xFF59A7E6),
              ],
              stops: [0, 0.4, 0.78, 1],
            ).createShader(const Rect.fromLTWH(18, 26, 164, 138))
          : null;
    if (tint != null) bodyPaint.color = tint!;
    final hand = Paint();
    if (tint == null) {
      hand.shader = const LinearGradient(
        begin: Alignment.topRight,
        end: Alignment.bottomLeft,
        colors: [Color(0xFFA7E4FF), Color(0xFF6AB9EF)],
      ).createShader(const Rect.fromLTWH(8, 100, 184, 44));
    } else {
      hand.color = tint!;
    }
    canvas.save();
    canvas.translate(24, 121);
    canvas.rotate(0.3);
    _hand(canvas, const Rect.fromLTWH(-12, -18, 24, 33), hand);
    canvas.restore();
    final body = Path()
      ..moveTo(100, 38)
      ..cubicTo(148, 38, 180, 64, 182, 106)
      ..cubicTo(184, 137, 166, 158, 137, 162)
      ..cubicTo(116, 166, 84, 166, 63, 162)
      ..cubicTo(34, 158, 16, 137, 18, 106)
      ..cubicTo(20, 64, 52, 38, 100, 38)
      ..close();
    canvas.drawPath(body, bodyPaint);
    if (tint == null && bodyImage != null) {
      canvas.save();
      // Smooth geometry clips faint generated edge fragments at every scale.
      canvas.clipPath(body);
      canvas.drawImageRect(
        bodyImage!,
        PupuArtwork.bodySource,
        const Rect.fromLTWH(17, 37, 166, 128),
        Paint()..filterQuality = FilterQuality.high,
      );
      canvas.restore();
    }
    // The cheek hand must sit in front of the body, as in the approved icon.
    canvas.save();
    canvas.translate(177, 121);
    if (happy || mood == PupuMood.listen) {
      canvas.rotate(-0.65 + (happy ? math.sin(time * 8) * 0.2 : 0));
      _hand(canvas, const Rect.fromLTWH(-9, -28, 22, 31), hand);
    } else if (mood == PupuMood.think) {
      canvas.rotate(-0.3);
      _hand(canvas, const Rect.fromLTWH(-22, -30, 26, 29), hand);
    } else {
      canvas.rotate(-0.3);
      _hand(canvas, const Rect.fromLTWH(-10, -18, 23, 33), hand);
    }
    canvas.restore();
    // 单色时五官反白，否则整个图标会糊成一团。
    final ink = Paint()
      ..color = tint == null
          ? const Color(0xFF102752)
          : tint!.computeLuminance() > .5
          ? const Color(0xFF182132)
          : Colors.white;
    final line = Paint()
      ..color = ink.color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 4.4
      ..strokeCap = StrokeCap.round;
    final blinkPhase = time % 5.4;
    final blink = blinkPhase > 5.18
        ? (math.sin((blinkPhase - 5.18) / .22 * math.pi)).clamp(0.0, 1.0)
        : 0.0;
    final look = mood == PupuMood.think ? const Offset(3, -5) : gaze * 3;
    for (final x in [69.0, 131.0]) {
      final eye = Offset(x, 80) + look;
      if (happy || asleep) {
        final p = Path()
          ..moveTo(eye.dx - 7, eye.dy + (asleep ? -1 : 3))
          ..quadraticBezierTo(
            eye.dx,
            eye.dy + (asleep ? 5 : -9),
            eye.dx + 7,
            eye.dy + (asleep ? -1 : 3),
          );
        canvas.drawPath(p, line..strokeWidth = 3.8);
      } else {
        canvas.drawOval(
          Rect.fromCenter(center: eye, width: 12, height: 16 * (1 - blink) + 1),
          ink,
        );
      }
    }
    final mouth = Path()
      ..moveTo(94, 91)
      ..quadraticBezierTo(100, mood == PupuMood.think ? 94 : 97, 107, 90);
    canvas.drawPath(mouth, line..strokeWidth = 3.2);
    canvas.restore();
  }

  void _hand(Canvas canvas, Rect rect, Paint fallback) {
    if (tint != null) {
      canvas.drawOval(rect, fallback);
      return;
    }
    canvas.drawOval(
      rect.shift(const Offset(-1, 2)),
      Paint()
        ..color = const Color(0x182B699A)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2),
    );
    canvas.drawOval(
      rect,
      Paint()
        ..shader = const RadialGradient(
          center: Alignment(-0.3, -0.7),
          radius: 1.2,
          colors: [Color(0xFFB3E9FF), Color(0xFF85D0F9), Color(0xFF61ADE8)],
        ).createShader(rect),
    );
  }

  void _paintPeek(Canvas canvas) {
    canvas.save();
    if (dockSide == 'right') {
      canvas.translate(200, 0);
      canvas.scale(-1, 1);
    }
    // Rotate the character's head sideways into the desktop. The two hands stay on the edge.
    canvas.save();
    canvas.translate(100 + math.sin(time * 1.8) * 1.0, 95);
    canvas.rotate(math.pi / 2 + math.sin(time * 1.4) * 0.015);
    canvas.translate(-100, -112);
    final head = Paint()
      ..shader = const RadialGradient(
        center: Alignment(0.35, -0.65),
        radius: 1.1,
        colors: [Color(0xFFB5E7FF), Color(0xFF94D6FA), Color(0xFF72B9EC)],
        stops: [0, 0.45, 1],
      ).createShader(const Rect.fromLTWH(32, 30, 136, 134));
    canvas.drawOval(const Rect.fromLTWH(32, 30, 136, 134), head);
    if (bodyImage != null) {
      canvas.save();
      canvas.clipPath(Path()..addOval(const Rect.fromLTWH(32, 30, 136, 134)));
      canvas.drawImageRect(
        bodyImage!,
        PupuArtwork.bodySource,
        const Rect.fromLTWH(31, 29, 138, 136),
        Paint()..filterQuality = FilterQuality.high,
      );
      canvas.restore();
    }
    final ink = Paint()..color = const Color(0xFF102752);
    final line = Paint()
      ..color = ink.color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.8
      ..strokeCap = StrokeCap.round;
    final blink = time % 5.4 > 5.18;
    for (final x in [74.0, 126.0]) {
      if (blink) {
        canvas.drawLine(Offset(x - 5, 80), Offset(x + 5, 80), line);
      } else {
        canvas.drawOval(
          Rect.fromCenter(
            center: Offset(x, 80) + gaze * 1.2,
            width: 11,
            height: 16,
          ),
          ink,
        );
      }
    }
    canvas.drawPath(
      Path()
        ..moveTo(91, 98)
        ..quadraticBezierTo(100, 106, 109, 98),
      line,
    );
    canvas.restore();
    for (final y in [43.0, 147.0]) {
      final paw = Rect.fromCenter(
        center: Offset(108, y),
        width: 24,
        height: 27,
      );
      canvas.drawOval(
        paw.shift(const Offset(2, 1)),
        Paint()
          ..color = const Color(0x1A245C91)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 2),
      );
      canvas.drawOval(
        paw,
        Paint()
          ..shader = const LinearGradient(
            begin: Alignment.topRight,
            end: Alignment.bottomLeft,
            colors: [Color(0xFFB7E9FF), Color(0xFF83C8F1)],
          ).createShader(paw),
      );
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant PupuPainter oldDelegate) =>
      time != oldDelegate.time ||
      mood != oldDelegate.mood ||
      gaze != oldDelegate.gaze ||
      press != oldDelegate.press ||
      dockSide != oldDelegate.dockSide ||
      tint != oldDelegate.tint ||
      bodyImage != oldDelegate.bodyImage;
}
