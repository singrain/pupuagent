import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';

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
  list,
  moon,
  wecom,
  weixin,
  // Project icons: a project is a grouping of work; the icon should say what.
  code,
  gamepad,
  doc,
  chart,
  brush,
  cube,
  // Steer a queued message into the running turn: arrow into a box.
  insert,
  // Session search: ring plus handle.
  search,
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
      case PupuSymbol.list:
        for (final y in [7.0, 12.0, 17.0]) {
          line(4, y, 5.6, y);
          line(9.4, y, 20, y);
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

      // Project icons: a few strokes each, same pen and weight as existing symbols.
      case PupuSymbol.code:
        path([const Offset(9, 8), const Offset(5, 12), const Offset(9, 16)]);
        path([const Offset(15, 8), const Offset(19, 12), const Offset(15, 16)]);
        line(13.5, 6, 10.5, 18);
      case PupuSymbol.gamepad:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(2, 6, 20, 12),
            const Radius.circular(6),
          ),
          p,
        );
        line(7, 10, 7, 14);
        line(5, 12, 9, 12);
        canvas.drawCircle(const Offset(16, 11), 1.1, p);
        canvas.drawCircle(const Offset(18.4, 14), 1.1, p);
      case PupuSymbol.doc:
        path([
          const Offset(6, 3),
          const Offset(14, 3),
          const Offset(18, 7),
          const Offset(18, 21),
          const Offset(6, 21),
          const Offset(6, 3),
        ]);
        path([const Offset(14, 3), const Offset(14, 7), const Offset(18, 7)]);
        line(9, 12, 15, 12);
        line(9, 16, 15, 16);
      case PupuSymbol.chart:
        line(6, 20, 6, 13);
        line(12, 20, 12, 7);
        line(18, 20, 18, 10);
      case PupuSymbol.brush:
        path([
          const Offset(3, 21),
          const Offset(6.5, 14.5),
          const Offset(9.5, 17.5),
          const Offset(3, 21),
        ]);
        line(8, 16, 17.5, 6.5);
        line(16, 4, 20, 8);
      case PupuSymbol.cube:
        path([
          const Offset(12, 3),
          const Offset(20, 7.5),
          const Offset(20, 16.5),
          const Offset(12, 21),
          const Offset(4, 16.5),
          const Offset(4, 7.5),
          const Offset(12, 3),
        ]);
        line(12, 12, 12, 21);
        line(12, 12, 4, 7.5);
        line(12, 12, 20, 7.5);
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
      case PupuSymbol.search:
        // Lens upper-left, handle lower-right so the optical centre sits mid-grid.
        canvas.drawCircle(const Offset(10.5, 10.5), 6.2, p);
        path([const Offset(15, 15), const Offset(19.5, 19.5)]);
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
      case PupuSymbol.insert:
        // Arrow into a box: this one enters the running turn.
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(9, 5, 12, 14),
            const Radius.circular(3),
          ),
          p,
        );
        path([const Offset(2, 12), const Offset(8.6, 12)]);
        path([
          const Offset(6, 9.4),
          const Offset(8.6, 12),
          const Offset(6, 14.6),
        ]);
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
      case PupuSymbol.weixin:
        canvas.drawPath(
          Path()
            ..moveTo(7.5, 16)
            ..lineTo(3.5, 18)
            ..lineTo(4.4, 14.4)
            ..cubicTo(-2, 9, 3, 2.5, 10, 2.5)
            ..quadraticBezierTo(16, 2.5, 18, 7),
          p,
        );
        canvas.drawPath(
          Path()
            ..moveTo(18, 20)
            ..lineTo(21, 21.5)
            ..lineTo(20.3, 18.7)
            ..cubicTo(26, 15, 22, 9, 16, 9)
            ..cubicTo(7, 9, 7, 20, 16, 20)
            ..close(),
          p,
        );
        final dot = Paint()..color = color;
        for (final point in const [Offset(7, 8), Offset(12, 8), Offset(14, 14), Offset(18.5, 14)]) {
          canvas.drawCircle(point, 1, dot);
        }
      case PupuSymbol.wecom:
        // WeCom official mark (SVG from the web) as Flutter paths. Five subpaths need
        // evenOdd — the mark is hollow by outline; nonzero fills the holes. The only filled icon.
        //
        // Denser than the line icons; scaled to fill the 24 grid (x 1.76–20.44 / y 3.75–21.5).
        // This symbol only.
        canvas.save();
        canvas.translate(-1.76, -3.75);
        canvas.scale(24 / 18.68, 24 / 17.75);
        canvas.drawPath(
          Path()
            ..fillType = PathFillType.evenOdd
            ..moveTo(20.44, 16.59)
            ..arcToPoint(
              const Offset(19.4, 17.01),
              radius: const Radius.circular(3),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(18.27, 17.7),
              radius: const Radius.circular(2.52),
              largeArc: false,
              clockwise: true,
            )
            ..cubicTo(18.32, 17.31, 18.52, 16.96, 18.81, 16.7)
            ..arcToPoint(
              const Offset(19.32, 15.48),
              radius: const Radius.circular(3.74),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(20.44, 16.59),
              radius: const Radius.circular(1.11),
              largeArc: true,
              clockwise: true,
            )
            ..close()
            ..moveTo(18.4, 13.93)
            ..arcToPoint(
              const Offset(17.19, 13.4),
              radius: const Radius.circular(3.73),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(18.31, 12.29),
              radius: const Radius.circular(1.11),
              largeArc: true,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(18.72, 13.33),
              radius: const Radius.circular(3.03),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(19.4, 14.47),
              radius: const Radius.circular(2.53),
              largeArc: false,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(18.41, 13.93),
              radius: const Radius.circular(1.68),
              largeArc: false,
              clockwise: true,
            )
            ..lineTo(18.4, 13.93)
            ..close()
            ..moveTo(16.57, 10)
            ..cubicTo(16.23, 7.19, 13.32, 4.99, 9.8, 4.99)
            ..cubicTo(6.05, 4.99, 3, 7.49, 3, 10.56)
            ..arcToPoint(
              const Offset(5.43, 14.78),
              radius: const Radius.circular(5.21),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(6.17, 15.26),
              radius: const Radius.circular(6.87),
              largeArc: false,
              clockwise: false,
            )
            ..lineTo(5.87, 16.46)
            ..cubicTo(5.98, 16.52, 6.08, 16.57, 6.19, 16.62)
            ..lineTo(7.72, 15.86)
            ..cubicTo(7.94, 15.91, 8.18, 15.95, 8.41, 15.99)
            ..cubicTo(8.56, 16.02, 8.7, 16.04, 8.86, 16.06)
            ..arcToPoint(
              const Offset(11.7, 15.9),
              radius: const Radius.circular(7.84),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(11.93, 17.11),
              radius: const Radius.circular(5.49),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(9.8, 17.36),
              radius: const Radius.circular(9.4),
              largeArc: false,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(7.89, 17.15),
              radius: const Radius.circular(9.23),
              largeArc: false,
              clockwise: true,
            )
            ..lineTo(5.13, 18.53)
            ..arcToPoint(
              const Offset(4.47, 18.46),
              radius: const Radius.circular(0.61),
              largeArc: false,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(4.25, 17.83),
              radius: const Radius.circular(0.62),
              largeArc: false,
              clockwise: true,
            )
            ..lineTo(4.75, 15.84)
            ..arcToPoint(
              const Offset(1.76, 10.56),
              radius: const Radius.circular(6.45),
              largeArc: false,
              clockwise: true,
            )
            ..cubicTo(1.76, 6.8, 5.36, 3.75, 9.8, 3.75)
            ..cubicTo(14.02, 3.75, 17.47, 6.5, 17.81, 10)
            ..arcToPoint(
              const Offset(17.22, 9.94),
              radius: const Radius.circular(5.41),
              largeArc: false,
              clockwise: false,
            )
            ..cubicTo(17, 9.95, 16.79, 9.97, 16.57, 10)
            ..close()
            ..moveTo(14, 14.39)
            ..cubicTo(14.37, 14.32, 14.72, 14.18, 15.04, 13.97)
            ..arcToPoint(
              const Offset(16.18, 13.29),
              radius: const Radius.circular(2.52),
              largeArc: false,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(15.64, 14.29),
              radius: const Radius.circular(1.69),
              largeArc: false,
              clockwise: true,
            )
            ..cubicTo(15.39, 14.66, 15.22, 15.07, 15.12, 15.5)
            ..arcToPoint(
              const Offset(14, 14.39),
              radius: const Radius.circular(1.11),
              largeArc: true,
              clockwise: true,
            )
            ..close()
            ..moveTo(16.01, 17.07)
            ..cubicTo(16.37, 17.32, 16.78, 17.5, 17.21, 17.6)
            ..arcToPoint(
              const Offset(16.1, 18.71),
              radius: const Radius.circular(1.11),
              largeArc: true,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(15.69, 17.67),
              radius: const Radius.circular(3.02),
              largeArc: false,
              clockwise: false,
            )
            ..arcToPoint(
              const Offset(15.01, 16.52),
              radius: const Radius.circular(2.53),
              largeArc: false,
              clockwise: true,
            )
            ..arcToPoint(
              const Offset(16.01, 17.08),
              radius: const Radius.circular(1.68),
              largeArc: false,
              clockwise: true,
            )
            ..lineTo(16.01, 17.07)
            ..close(),
          Paint()
            ..color = color
            ..style = PaintingStyle.fill
            ..isAntiAlias = true,
        );
        canvas.restore();
    }
  }

  @override
  bool shouldRepaint(covariant _LineIcon oldDelegate) =>
      oldDelegate.symbol != symbol || oldDelegate.color != color;
}

/// Selectable project icons. Stored as ids (enum names), not UI text.
/// Order is the picker order; the last is the default.
const projectIconIds = <String>[
  'code',
  'gamepad',
  'doc',
  'chart',
  'brush',
  'cube',
  'terminal',
  'globe',
  'monitor',
  'spark',
  'chat',
  'folder',
];

/// Default icon for unchosen or unknown ids.
const defaultProjectIcon = 'folder';

PupuSymbol projectSymbol(String id) {
  final wanted = projectIconIds.contains(id) ? id : defaultProjectIcon;
  return PupuSymbol.values.firstWhere(
    (symbol) => symbol.name == wanted,
    orElse: () => PupuSymbol.folder,
  );
}

/// The small icon before a sidebar row: project icon, task clock, channel mark, else bubble.
///
/// Here, not in the sidebar — it says what the row is, not how it is laid out.
PupuSymbol sessionSymbol(CompanionSession session) {
  if (session.kind == 'project') return projectSymbol(session.projectIcon);
  if (session.kind == 'task') return PupuSymbol.clock;
  if (session.sourceChannel == 'wecom') return PupuSymbol.wecom;
  if (session.sourceChannel == 'weixin') return PupuSymbol.weixin;
  return PupuSymbol.chat;
}
