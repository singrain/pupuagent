import 'dart:math' as math;

import 'package:flutter/material.dart';

class ThinkingIndicator extends StatefulWidget {
  const ThinkingIndicator({super.key, this.verifying = false, this.label});
  final bool verifying;
  final String? label;

  @override
  State<ThinkingIndicator> createState() => _ThinkingIndicatorState();
}

class _ThinkingIndicatorState extends State<ThinkingIndicator>
    with SingleTickerProviderStateMixin {
  late final _animation = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1200),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _animation.stop();
    } else if (!_animation.isAnimating) {
      _animation.repeat();
    }
  }

  @override
  void dispose() {
    _animation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final label = widget.verifying
        ? '\u6211\u6b63\u5728\u9a8c\u8bc1\u8fde\u63a5'
        : widget.label?.replaceFirst(RegExp(r'…+$'), '') ??
              '\u5514\uff0c\u8ba9\u6211\u60f3\u4e00\u4e0b';
    return Semantics(
      label: '$label\u2026',
      excludeSemantics: true,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 14,
              height: 1.65,
              color: Color(0xFF292929),
            ),
          ),
          const SizedBox(width: 3),
          AnimatedBuilder(
            animation: _animation,
            builder: (context, _) => Row(
              mainAxisSize: MainAxisSize.min,
              children: List.generate(3, (index) {
                final phase = (_animation.value - index * 0.14 + 1) % 1;
                final lift = _animation.isAnimating && phase < 0.45
                    ? math.sin(phase / 0.45 * math.pi) * 4
                    : 0.0;
                return Transform.translate(
                  offset: Offset(0, -lift),
                  child: const SizedBox(
                    width: 5,
                    height: 23,
                    child: Align(
                      alignment: Alignment(0, 0.4),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: Color(0xFF7890A0),
                          shape: BoxShape.circle,
                        ),
                        child: SizedBox(width: 3, height: 3),
                      ),
                    ),
                  ),
                );
              }),
            ),
          ),
        ],
      ),
    );
  }
}
