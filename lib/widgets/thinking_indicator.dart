import '../l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../ui/pupu_ui.dart';

class ThinkingIndicator extends StatefulWidget {
  const ThinkingIndicator({super.key, this.verifying = false, this.since});
  final bool verifying;

  /// 这一轮从什么时候开始。为空时从组件挂载算起。
  ///
  /// 传进来而不是自己记，是因为界面会重建：重建一次就重置计时，
  /// 跑了五分钟后换个窗口又从头数，反而更像卡住了。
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

  /// 超过一分钟才报时长：刚发呆几秒就跳出一个“0:03”只会显得焦躁。
  /// 一分钟以后用户真的会怀疑是不是卡住了，这时候数字才是安慰。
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

  /// 没到一分钟不用每秒重建；到点后改成每秒走一次，让数字真的在动。
  ///
  /// 统一在这里排而不是散在 initState 里：挂载时已经过了一分钟、或者
  /// 组件被重建换了 since，都要能立刻接上，否则数字会停在首帧不动。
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
    // 过了一分钟才报时长。刚发呆几秒就冒出 "0:03" 只会显得焦躁；
    // 一分钟以后用户真的会疑心是不是卡死，这时候数字才是安慰。
    final elapsed = _elapsed;
    final showElapsed = elapsed >= _quietFor;
    // 到点才出现的时长直接接在字后面（「工作中 12:00」），
    // 不再单独一个灰块，免得跟这句话被读成两件事。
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

  /// 只有分秒，不写“已持续”之类的字：看一眼就知道在动。
  /// 超过一小时才带上小时位，不然正常人读不出 90:41 是多少。
  static String _clock(Duration elapsed) {
    final seconds = elapsed.inSeconds;
    final minutes = seconds ~/ 60;
    final rest = (seconds % 60).toString().padLeft(2, '0');
    if (minutes < 60) return '$minutes:$rest';
    final hours = minutes ~/ 60;
    return '$hours:${(minutes % 60).toString().padLeft(2, '0')}:$rest';
  }
}

/// 跑了多久的时长。
///
/// 固定不换行：它每秒都在变字，不能让这一行的高度跟着抖动，
/// 否则数字一变整段对话就上下跳。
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
