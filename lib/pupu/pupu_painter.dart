import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';

class PupuPainter extends CustomPainter {
  PupuPainter({
    required this.time,
    required this.mood,
    required this.gaze,
    required this.press,
    this.dockSide,
    this.tint,
    this.working = false,
  });
  final double time;
  final PupuMood mood;
  final Offset gaze;
  final double press;
  final String? dockSide;
  /// 单色模式：用一个颜色代替青色渐变和深蓝墨色，给标题栏这种小尺寸、要跟文字同色系的场合用。
  final Color? tint;
  /// 工作态。单色时用画的手势表现打字；彩色时仍由上层换 PNG 素材，这里不插手。
  final bool working;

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
    // 单色下的工作态：手在轻微打字。幅度做得很小，小尺寸里也能看见在动，又不会看着烦。
    final typing = working && tint != null ? math.sin(time * 9) : 0.0;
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
          ? -0.08
          : mood == PupuMood.think
          ? 0.06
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
              center: Alignment(0.35, -0.75),
              radius: 1.1,
              colors: [
                Color(0xFFB5E7FF),
                Color(0xFF94D6FA),
                Color(0xFF7BC5F3),
                Color(0xFF6BB0E6),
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
        colors: [Color(0xFF9BDBFB), Color(0xFF72BAEE)],
      ).createShader(const Rect.fromLTWH(8, 100, 184, 44));
    } else {
      hand.color = tint!;
    }
    canvas.save();
    canvas.translate(24, 121 + typing * 3);
    canvas.rotate(0.3 + typing * 0.12);
    canvas.drawOval(const Rect.fromLTWH(-13.5, -18, 27, 36), hand);
    canvas.restore();
    canvas.save();
    canvas.translate(177, 121 - typing * 3);
    if (typing != 0 && !happy && mood != PupuMood.listen && mood != PupuMood.think) {
      canvas.rotate(-0.3 - typing * 0.12);
      canvas.drawOval(const Rect.fromLTWH(-13.5, -18, 27, 36), hand);
    } else if (happy || mood == PupuMood.listen) {
      canvas.rotate(-0.65 + (happy ? math.sin(time * 8) * 0.2 : 0));
      canvas.drawOval(const Rect.fromLTWH(-9, -28, 22, 35), hand);
    } else if (mood == PupuMood.think) {
      canvas.drawOval(const Rect.fromLTWH(-18, -21, 22, 27), hand);
    } else {
      canvas.rotate(-0.3);
      canvas.drawOval(const Rect.fromLTWH(-13.5, -18, 27, 36), hand);
    }
    canvas.restore();
    final body = Path()
      ..moveTo(100, 26)
      ..cubicTo(148, 26, 180, 58, 182, 102)
      ..cubicTo(184, 137, 166, 158, 137, 162)
      ..cubicTo(116, 166, 84, 166, 63, 162)
      ..cubicTo(34, 158, 16, 137, 18, 102)
      ..cubicTo(20, 58, 52, 26, 100, 26)
      ..close();
    canvas.drawPath(body, bodyPaint);
    // 单色时五官反白，否则整个图标会糊成一团。
    final ink = Paint()
      ..color = tint == null ? const Color(0xFF102752) : Colors.white;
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
    for (final x in [65.0, 135.0]) {
      final eye = Offset(x, 88) + look;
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
          Rect.fromCenter(center: eye, width: 15, height: 20 * (1 - blink) + 2),
          ink,
        );
      }
    }
    final mouth = Path()
      ..moveTo(91, 96)
      ..quadraticBezierTo(100, mood == PupuMood.think ? 99 : 104, 109, 96);
    canvas.drawPath(mouth, line..strokeWidth = 3.8);
    canvas.restore();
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
            width: 13,
            height: 20,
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
  bool shouldRepaint(covariant PupuPainter oldDelegate) => true;
}
