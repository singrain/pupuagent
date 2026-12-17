import 'package:flutter/material.dart';

import '../ui/pupu_ui.dart';

/// The composer's Live entry: a rounded pill with a waveform mark and "Live",
/// echoing the reference capsule. Inactive is quiet outline; active uses the
/// accent outline and a light tint so the Live session is obvious at a glance.
class LivePill extends StatelessWidget {
  const LivePill({
    super.key,
    required this.active,
    required this.tooltip,
    required this.onPressed,
  });

  final bool active;
  final String tooltip;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    final fg = active ? colors.accent : colors.muted;
    return Tooltip(
      message: tooltip,
      child: Semantics(
        button: true,
        selected: active,
        label: 'Live',
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(16),
            onTap: onPressed,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              height: 30,
              padding: const EdgeInsets.symmetric(horizontal: 11),
              decoration: BoxDecoration(
                color: active
                    ? colors.accent.withValues(alpha: 0.10)
                    : Colors.transparent,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: active ? colors.accent : colors.border,
                  width: active ? 1.5 : 1.1,
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  LiveWaveIcon(color: fg, height: 15),
                  const SizedBox(width: 6),
                  Text(
                    'Live',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: fg,
                      height: 1.1,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Five rounded vertical bars: short, tall, medium, tallest, short.
class LiveWaveIcon extends StatelessWidget {
  const LiveWaveIcon({super.key, required this.color, this.height = 16});

  final Color color;
  final double height;

  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size(height * 1.2, height),
    painter: _LiveWavePainter(color),
  );
}

class _LiveWavePainter extends CustomPainter {
  const _LiveWavePainter(this.color);
  final Color color;

  static const _fractions = <double>[0.34, 0.86, 0.58, 1.0, 0.44];

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.fill;
    const barWidth = 2.0;
    const gap = 2.0;
    final total = _fractions.length * barWidth + (_fractions.length - 1) * gap;
    var x = (size.width - total) / 2;
    for (final fraction in _fractions) {
      final barHeight = (size.height * fraction).clamp(3.0, size.height);
      final top = (size.height - barHeight) / 2;
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromLTWH(x, top, barWidth, barHeight),
          const Radius.circular(1.2),
        ),
        paint,
      );
      x += barWidth + gap;
    }
  }

  @override
  bool shouldRepaint(covariant _LiveWavePainter old) => old.color != color;
}
