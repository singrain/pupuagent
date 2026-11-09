import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import 'pupu_painter.dart';
import 'pupu_artwork.dart';

/// One work pose shared by desktop, edge, island and expanded chat surfaces.
class PupuCharacter extends StatelessWidget {
  const PupuCharacter({
    super.key,
    required this.size,
    required this.time,
    required this.mood,
    this.working = false,
    this.gaze = Offset.zero,
    this.press = 0,
    this.dockSide,
  });
  final Size size;
  final double time, press;
  final PupuMood mood;
  final bool working;
  final Offset gaze;
  final String? dockSide;

  @override
  Widget build(BuildContext context) {
    if (!working) {
      final reduced = MediaQuery.disableAnimationsOf(context);
      return FutureBuilder<ui.Image>(
        future: PupuArtwork.loadBody(),
        builder: (context, snapshot) => CustomPaint(
          size: size,
          painter: PupuPainter(
            time: reduced ? 0 : time,
            mood: mood,
            gaze: gaze,
            press: press,
            dockSide: dockSide,
            bodyImage: snapshot.data,
          ),
        ),
      );
    }
    // Respect Reduce Motion. Tiny alternating tilts suggest typing without
    // moving the pointer hit target or the native window.
    final reduced = MediaQuery.disableAnimationsOf(context);
    final beat = reduced ? 0.0 : math.sin(time * 12);
    return Semantics(
      label: 'Pupu 正在电脑前工作',
      child: SizedBox.fromSize(
        size: size,
        child: Transform.rotate(
          angle:
              (dockSide == 'left'
                  ? math.pi / 2
                  : dockSide == 'right'
                  ? -math.pi / 2
                  : 0) +
              beat * .012,
          child: Transform.translate(
            offset: Offset(0, beat.abs() * -.7),
            // The generated square has more transparent padding than the
            // painter. Match the visible body size, not the PNG canvas size.
            child: ClipRect(
              child: Transform.scale(
                scale: 1.36,
                child: ClipPath(
                  clipper: const _WorkSilhouette(),
                  child: Image.asset(
                    'assets/design/pupu-working.png',
                    key: const ValueKey('pupu-working'),
                    fit: BoxFit.contain,
                    filterQuality: FilterQuality.high,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Match the sprite's visible contour, excluding detached alpha edge noise.
/// The path is mapped into the contain-fit square, also in non-square pet views.
class _WorkSilhouette extends CustomClipper<Path> {
  const _WorkSilhouette();

  @override
  Path getClip(Size size) {
    final side = math.min(size.width, size.height);
    final matrix = Matrix4.identity()
      ..translateByDouble(
        (size.width - side) / 2,
        (size.height - side) / 2,
        0,
        1,
      )
      ..scaleByDouble(side, side, 1, 1);
    return (Path()
          ..moveTo(.493, .216)
          ..cubicTo(.68, .21, .844, .384, .851, .603)
          ..cubicTo(.861, .67, .851, .718, .813, .731)
          ..lineTo(.762, .734)
          ..lineTo(.762, .755)
          ..lineTo(.237, .755)
          ..lineTo(.237, .734)
          ..cubicTo(.164, .738, .13, .697, .13, .62)
          ..cubicTo(.113, .42, .27, .216, .493, .216)
          ..close())
        .transform(matrix.storage);
  }

  @override
  bool shouldReclip(covariant _WorkSilhouette oldClipper) => false;
}
