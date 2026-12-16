import '../l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../ui/pupu_ui.dart';

class ThinkingIndicator extends StatefulWidget {
  const ThinkingIndicator({super.key, this.verifying = false, this.since});
  final bool verifying;

  /// When this turn started; null = component mount time.
  ///
  /// Passed in rather than tracked here: a rebuild would reset the clock and look stuck.
  final DateTime? since;

  @override
  State<ThinkingIndicator> createState() => _ThinkingIndicatorState();
}

class _ThinkingIndicatorState extends State<ThinkingIndicator>
    with SingleTickerProviderStateMixin {
  late final _animation = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1200),
  );

  /// Show the timer only after a minute; a few seconds in, 0:03 just looks nervous.
  static const _quietFor = Duration(minutes: 1);

  Timer? _tick;
  DateTime? _started;

  DateTime get _start => _started ??= widget.since ?? DateTime.now();

  Duration get _elapsed => DateTime.now().difference(_start);

  @override
  void initState() {
    super.initState();
    _started = widget.since ?? DateTime.now();
    _armTicker();
  }

  /// No per-second rebuild before a minute; afterwards once a second. Scheduled
  ///
  /// centrally so mount or a changed since picks it up.
  void _armTicker() {
    _tick?.cancel();
    final left = _quietFor - _elapsed;
    if (left <= Duration.zero) {
      _startSecondly();
      return;
    }
    _tick = Timer(left, () {
      if (!mounted) return;
      setState(() {});
      _startSecondly();
    });
  }

  void _startSecondly() {
    _tick?.cancel();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void didUpdateWidget(covariant ThinkingIndicator oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.since != widget.since) {
      _started = widget.since ?? DateTime.now();
      _armTicker();
      setState(() {});
    }
  }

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
    _tick?.cancel();
    _animation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final label = widget.verifying ? tr("我正在验证连接") : tr("工作中");
    // Only after a minute; the timer joins the sentence (working 12:00) rather than a separate block.
    final elapsed = _elapsed;
    final showElapsed = elapsed >= _quietFor;
    // joins the text instead of a separate grey block
    return Semantics(
      label: showElapsed
          ? '$label\u2026 ${_clock(elapsed)}'
          : '$label\u2026',
      excludeSemantics: true,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(label, style: PupuType.chat(context)),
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
                  child: SizedBox(
                    width: 5,
                    height: 23,
                    child: Align(
                      alignment: Alignment(0, 0.4),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: PupuColors.of(context).secondary,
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
          if (showElapsed) ...[
            const SizedBox(width: 6),
            _ElapsedBadge(text: _clock(elapsed)),
          ],
        ],
      ),
    );
  }

  /// m:ss only; hours appear past an hour, since nobody reads 90:41.
  static String _clock(Duration elapsed) {
    final seconds = elapsed.inSeconds;
    final minutes = seconds ~/ 60;
    final rest = (seconds % 60).toString().padLeft(2, '0');
    if (minutes < 60) return '$minutes:$rest';
    final hours = minutes ~/ 60;
    return '$hours:${(minutes % 60).toString().padLeft(2, '0')}:$rest';
  }
}

/// Elapsed duration.
///
/// Always single-line: changing digits must not make the row jump.
class _ElapsedBadge extends StatelessWidget {
  const _ElapsedBadge({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(
      fontSize: 10.5,
      height: 1.5,
      color: PupuColors.of(context).muted,
      fontFeatures: [FontFeature.tabularFigures()],
    ),
  );
}
