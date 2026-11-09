import 'package:flutter/material.dart';

/// Brand lettering, rather than a second font for ordinary app text.
class PupuWordmark extends StatelessWidget {
  const PupuWordmark({super.key, this.width = 44, this.color});
  final double width;
  final Color? color;

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'pupu',
    image: true,
    child: CustomPaint(
      key: const ValueKey('pupu-wordmark'),
      size: Size(width, width * 78 / 220),
      painter: PupuWordmarkPainter(
        color ?? DefaultTextStyle.of(context).style.color ?? Colors.black,
      ),
    ),
  );
}

class PupuWordmarkPainter extends CustomPainter {
  const PupuWordmarkPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 220, size.height / 78);
    final ink = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 13
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    for (final x in [8.0, 120.0]) {
      canvas.drawLine(Offset(x, 30), Offset(x, 69), ink);
      canvas.drawCircle(Offset(x + 18, 27), 18, ink);
    }
    for (final x in [66.0, 178.0]) {
      canvas.drawPath(
        Path()
          ..moveTo(x, 10)
          ..lineTo(x, 29)
          ..cubicTo(x, 53, x + 32, 53, x + 32, 29)
          ..lineTo(x + 32, 10),
        ink,
      );
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant PupuWordmarkPainter oldDelegate) =>
      color != oldDelegate.color;
}
