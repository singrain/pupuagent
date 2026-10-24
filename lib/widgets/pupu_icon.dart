import 'package:flutter/material.dart';

enum PupuSymbol {
  grid,
  terminal,
  globe,
  monitor,
  check,
  back,
  copy,
  phone,
  plus,
  chevronRight,
  chevronDown,
  refresh,
  attachment,
  mic,
  trash,
  chat,
  clock,
  compose,
  expand,
  collapse,
  close,
  send,
  stop,
  memory,
  folder,
  settings,
  spark,
  moon,
}

/// A small consistent line-icon set; no font or remote asset dependency.
class PupuIcon extends StatelessWidget {
  const PupuIcon(this.symbol, {super.key, this.size = 18, this.color});
  final PupuSymbol symbol;
  final double size;
  final Color? color;
  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: CustomPaint(
      size: Size.square(size),
      painter: _LineIcon(
        symbol,
        color ?? IconTheme.of(context).color ?? const Color(0xFF666666),
      ),
    ),
  );
}

class _LineIcon extends CustomPainter {
  _LineIcon(this.symbol, this.color);
  final PupuSymbol symbol;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 24, size.height / 24);
    final p = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.65
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    void line(double x, double y, double a, double b) =>
        canvas.drawLine(Offset(x, y), Offset(a, b), p);
    void path(List<Offset> points) {
      final q = Path()..moveTo(points.first.dx, points.first.dy);
      for (final v in points.skip(1)) {
        q.lineTo(v.dx, v.dy);
      }
      canvas.drawPath(q, p);
    }

    switch (symbol) {
      case PupuSymbol.grid:
        for (final x in [4.0, 14.0]) {
          for (final y in [4.0, 14.0]) {
            canvas.drawRRect(
              RRect.fromRectAndRadius(
                Rect.fromLTWH(x, y, 6, 6),
                const Radius.circular(1.6),
              ),
              p,
            );
          }
        }
      case PupuSymbol.terminal:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(3, 4, 18, 16),
            const Radius.circular(3),
          ),
          p,
        );
        path([const Offset(7, 9), const Offset(10, 12), const Offset(7, 15)]);
        line(13, 15, 17, 15);
      case PupuSymbol.globe:
        canvas.drawCircle(const Offset(12, 12), 9, p);
        canvas.drawOval(const Rect.fromLTWH(8, 3, 8, 18), p);
        line(3, 12, 21, 12);
      case PupuSymbol.monitor:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(3, 4, 18, 13),
            const Radius.circular(2.5),
          ),
          p,
        );
        line(12, 17, 12, 21);
        line(8, 21, 16, 21);

      case PupuSymbol.copy:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(8, 8, 12, 13),
            const Radius.circular(2),
          ),
          p,
        );
        canvas.drawPath(
          Path()
            ..moveTo(15, 4)
            ..lineTo(6, 4)
            ..quadraticBezierTo(3, 4, 3, 7)
            ..lineTo(3, 16),
          p,
        );
      case PupuSymbol.phone:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(6, 2, 12, 20),
            const Radius.circular(3),
          ),
          p,
        );
        line(10, 5, 14, 5);
        line(11, 19, 13, 19);
      case PupuSymbol.plus:
        line(12, 5, 12, 19);
        line(5, 12, 19, 12);
      case PupuSymbol.chevronRight:
        path([const Offset(9, 5), const Offset(16, 12), const Offset(9, 19)]);
      case PupuSymbol.chevronDown:
        path([const Offset(5, 9), const Offset(12, 16), const Offset(19, 9)]);
      case PupuSymbol.refresh:
        canvas.drawPath(
          Path()
            ..moveTo(20, 10)
            ..cubicTo(18, 1, 5, 2, 4, 11)
            ..cubicTo(3, 20, 16, 24, 20, 16),
          p,
        );
        path([const Offset(20, 4), const Offset(20, 10), const Offset(14, 10)]);
      case PupuSymbol.attachment:
        canvas.drawPath(
          Path()
            ..moveTo(8, 12)
            ..lineTo(8, 7)
            ..cubicTo(8, 1, 17, 1, 17, 7)
            ..lineTo(17, 17)
            ..cubicTo(17, 24, 5, 24, 5, 17)
            ..lineTo(5, 8)
            ..moveTo(11, 8)
            ..lineTo(11, 17)
            ..quadraticBezierTo(11, 19, 13, 18)
            ..lineTo(13, 8),
          p,
        );
      case PupuSymbol.back:
        line(20, 12, 4, 12);
        path([const Offset(10, 6), const Offset(4, 12), const Offset(10, 18)]);
      case PupuSymbol.check:
        path([const Offset(5, 12), const Offset(10, 17), const Offset(20, 7)]);
        break;
      case PupuSymbol.mic:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(9, 2, 6, 13),
            const Radius.circular(3),
          ),
          p,
        );
        canvas.drawPath(
          Path()
            ..moveTo(5, 11)
            ..cubicTo(5, 21, 19, 21, 19, 11),
          p,
        );
        line(12, 19, 12, 23);
        line(8, 23, 16, 23);
      case PupuSymbol.trash:
        path([
          const Offset(5, 7),
          const Offset(6, 21),
          const Offset(18, 21),
          const Offset(19, 7),
        ]);
        line(3, 7, 21, 7);
        path([
          const Offset(8, 7),
          const Offset(8, 3),
          const Offset(16, 3),
          const Offset(16, 7),
        ]);
        line(10, 11, 10, 17);
        line(14, 11, 14, 17);

      case PupuSymbol.chat:
        canvas.drawPath(
          Path()
            ..moveTo(7, 18)
            ..lineTo(3, 21)
            ..lineTo(3, 6)
            ..quadraticBezierTo(3, 3, 6, 3)
            ..lineTo(18, 3)
            ..quadraticBezierTo(21, 3, 21, 6)
            ..lineTo(21, 15)
            ..quadraticBezierTo(21, 18, 18, 18)
            ..close(),
          p,
        );
      case PupuSymbol.clock:
        canvas.drawCircle(const Offset(12, 12), 8.5, p);
        path([const Offset(12, 7), const Offset(12, 12), const Offset(16, 14)]);
      case PupuSymbol.compose:
        path([
          const Offset(10, 4),
          const Offset(5, 4),
          const Offset(4, 5),
          const Offset(4, 19),
          const Offset(19, 19),
          const Offset(19, 14),
        ]);
        path([
          const Offset(10, 14),
          const Offset(11, 10),
          const Offset(19, 2),
          const Offset(22, 5),
          const Offset(14, 13),
          const Offset(10, 14),
        ]);
      case PupuSymbol.expand:
        path([const Offset(9, 3), const Offset(3, 3), const Offset(3, 9)]);
        line(3, 3, 10, 10);
        path([
          const Offset(15, 21),
          const Offset(21, 21),
          const Offset(21, 15),
        ]);
        line(21, 21, 14, 14);
      case PupuSymbol.collapse:
        path([const Offset(3, 10), const Offset(10, 10), const Offset(10, 3)]);
        line(10, 10, 3, 3);
        path([
          const Offset(21, 14),
          const Offset(14, 14),
          const Offset(14, 21),
        ]);
        line(14, 14, 21, 21);
      case PupuSymbol.close:
        line(6, 6, 18, 18);
        line(18, 6, 6, 18);
      case PupuSymbol.send:
        line(12, 20, 12, 4);
        path([const Offset(6, 10), const Offset(12, 4), const Offset(18, 10)]);
      case PupuSymbol.stop:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(6, 6, 12, 12),
            const Radius.circular(2),
          ),
          p,
        );
      case PupuSymbol.memory:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(5, 3, 14, 18),
            const Radius.circular(2),
          ),
          p,
        );
        line(9, 8, 15, 8);
        line(9, 12, 15, 12);
        line(9, 16, 13, 16);
      case PupuSymbol.folder:
        canvas.drawPath(
          Path()
            ..moveTo(3, 7)
            ..lineTo(3, 5)
            ..lineTo(10, 5)
            ..lineTo(12, 8)
            ..lineTo(21, 8)
            ..lineTo(21, 19)
            ..lineTo(3, 19)
            ..close(),
          p,
        );
      case PupuSymbol.settings:
        line(3, 7, 21, 7);
        line(3, 17, 21, 17);
        canvas.drawCircle(
          const Offset(8, 7),
          3,
          Paint()
            ..color = color
            ..style = PaintingStyle.fill,
        );
        canvas.drawCircle(
          const Offset(16, 17),
          3,
          Paint()
            ..color = color
            ..style = PaintingStyle.fill,
        );
      case PupuSymbol.spark:
        path([
          const Offset(12, 2),
          const Offset(15, 9),
          const Offset(22, 12),
          const Offset(15, 15),
          const Offset(12, 22),
          const Offset(9, 15),
          const Offset(2, 12),
          const Offset(9, 9),
          const Offset(12, 2),
        ]);
      case PupuSymbol.moon:
        canvas.drawPath(
          Path()
            ..moveTo(19, 16)
            ..cubicTo(8, 20, 4, 10, 10, 4)
            ..cubicTo(-2, 7, 4, 26, 17, 20)
            ..lineTo(19, 16),
          p,
        );
    }
  }

  @override
  bool shouldRepaint(covariant _LineIcon oldDelegate) =>
      oldDelegate.symbol != symbol || oldDelegate.color != color;
}
