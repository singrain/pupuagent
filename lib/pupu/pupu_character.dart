import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import 'pupu_painter.dart';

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
    this.tint,
  });
  final Size size;
  final double time, press;
  final PupuMood mood;
  final bool working;
  final Offset gaze;
  final String? dockSide;
  /// 单色：用同一个颜色画整个身体和五官，跟旁边的文字同色系。
  final Color? tint;

  @override
  Widget build(BuildContext context) {
    // 单色模式改用预生成的单色素材：同一张画、同一台电脑，只是抽掉了颜色，
    // 再用 ColorFiltered 上成标题那个色。彩色版原图不动。
    if (!working) {
      return CustomPaint(
        size: size,
        painter: PupuPainter(
          time: time,
          mood: mood,
          gaze: gaze,
          press: press,
          dockSide: dockSide,
          tint: tint,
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
                child: tint == null
                    ? Image.asset(
                        'assets/design/pupu-working.png',
                        key: const ValueKey('pupu-working'),
                        fit: BoxFit.contain,
                        filterQuality: FilterQuality.medium,
                      )
                    // 单色图是白色 + alpha 深浅，这里直接把它染成标题色。
                    : ColorFiltered(
                        colorFilter: ColorFilter.mode(tint!, BlendMode.srcIn),
                        child: Image.asset(
                          'assets/design/pupu-working-mono.png',
                          key: const ValueKey('pupu-working-mono'),
                          fit: BoxFit.contain,
                          filterQuality: FilterQuality.medium,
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
