import 'package:flutter/material.dart';

import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// One line in the Live transcript (user words, spoken reply, or an action note).
class LiveLine {
  const LiveLine(this.role, this.text, {this.at});
  final String role; // 'user' | 'assistant' | 'action' | 'notice'
  final String text;
  final DateTime? at;
}

/// Full-window Live panel: what Pupu is doing right now, what was said, and the
/// controls to interrupt or leave. Presentational only; state lives in main.dart.
class LivePanel extends StatefulWidget {
  const LivePanel({
    super.key,
    required this.phase,
    required this.task,
    required this.say,
    required this.action,
    required this.lines,
    required this.confirm,
    required this.notice,
    required this.listening,
    this.speechLanguage = 'auto',
    this.onCycleLanguage,
    required this.onSend,
    required this.onInterrupt,
    required this.onStop,
    required this.onConfirm,
  });

  final String phase; // listening | thinking | acting | speaking
  final String task;
  final String say;
  final String action;
  final List<LiveLine> lines;
  final Map<String, dynamic>? confirm;
  final String notice;
  final bool listening;
  final String speechLanguage; // auto | zh | en
  final VoidCallback? onCycleLanguage;
  final ValueChanged<String> onSend;
  final VoidCallback onInterrupt;
  final VoidCallback onStop;
  final ValueChanged<bool> onConfirm;

  @override
  State<LivePanel> createState() => _LivePanelState();
}

class _LivePanelState extends State<LivePanel> {
  final _input = TextEditingController();
  final _scroll = ScrollController();

  @override
  void didUpdateWidget(covariant LivePanel old) {
    super.didUpdateWidget(old);
    if (widget.lines.length != old.lines.length) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) {
          _scroll.jumpTo(_scroll.position.maxScrollExtent);
        }
      });
    }
  }

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  String _phaseLabel() {
    switch (widget.phase) {
      case 'listening':
        return tr('正在聆听');
      case 'thinking':
        return tr('正在思考');
      case 'observing':
        return tr('正在观察屏幕');
      case 'acting':
        return tr('正在操作电脑');
      case 'speaking':
        return tr('正在说话');
      default:
        return tr('正在准备');
    }
  }

  void _submit() {
    final text = _input.text.trim();
    if (text.isEmpty) return;
    _input.clear();
    widget.onSend(text);
  }

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    return ColoredBox(
      color: Colors.black.withValues(alpha: 0.28),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560, maxHeight: 640),
          child: Material(
            color: colors.surface,
            borderRadius: BorderRadius.circular(20),
            elevation: 18,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      // A visible Live panel means Live is active: green, always.
                      _Pulse(active: true, colors: colors),
                      const SizedBox(width: 8),
                      Text(
                        'Live',
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                          color: colors.text,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        _phaseLabel(),
                        style: TextStyle(fontSize: 12.5, color: colors.muted),
                      ),
                      const Spacer(),
                      if (widget.onCycleLanguage != null)
                        Tooltip(
                          message: tr('识别语言'),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(8),
                            onTap: widget.onCycleLanguage,
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 4,
                              ),
                              child: Text(
                                widget.speechLanguage == 'auto'
                                    ? tr('自动')
                                    : widget.speechLanguage == 'zh'
                                    ? tr('中文')
                                    : 'EN',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: colors.muted,
                                ),
                              ),
                            ),
                          ),
                        ),
                      TextButton(
                        onPressed: widget.onInterrupt,
                        child: Text(tr('打断')),
                      ),
                      TextButton(
                        onPressed: widget.onStop,
                        child: Text(tr('退出 Live')),
                      ),
                    ],
                  ),
                  if (widget.task.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      widget.task,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, color: colors.text),
                    ),
                  ],
                  const SizedBox(height: 10),
                  if (widget.say.isNotEmpty) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: colors.accent.withValues(alpha: 0.10),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Text(
                        widget.say,
                        style: TextStyle(fontSize: 14, color: colors.text),
                      ),
                    ),
                    const SizedBox(height: 8),
                  ],
                  if (widget.lines.isNotEmpty)
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 220),
                      child: ListView.builder(
                        controller: _scroll,
                        shrinkWrap: true,
                        itemCount: widget.lines.length,
                        itemBuilder: (_, index) {
                          final line = widget.lines[index];
                          final muted = line.role == 'action';
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 3),
                            child: Text(
                              line.text,
                              style: TextStyle(
                                fontSize: muted ? 11.5 : 13,
                                color: muted ? colors.muted : colors.text,
                              ),
                            ),
                          );
                        },
                      ),
                    ),
                  if (widget.action.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      widget.action,
                      style: TextStyle(fontSize: 11.5, color: colors.muted),
                    ),
                  ],
                  if (widget.notice.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      widget.notice,
                      style: TextStyle(
                        fontSize: 12.5,
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ],
                  if (widget.confirm != null) ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: colors.sidebar,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: colors.border),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${widget.confirm!['title'] ?? ''}',
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w600,
                              color: colors.text,
                            ),
                          ),
                          if ((widget.confirm!['detail'] ?? '')
                              .toString()
                              .isNotEmpty) ...[
                            const SizedBox(height: 4),
                            Text(
                              '${widget.confirm!['detail']}',
                              style: TextStyle(fontSize: 12.5, color: colors.muted),
                            ),
                          ],
                          const SizedBox(height: 8),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.end,
                            children: [
                              TextButton(
                                onPressed: () => widget.onConfirm(false),
                                child: Text(tr('拒绝')),
                              ),
                              const SizedBox(width: 8),
                              FilledButton(
                                onPressed: () => widget.onConfirm(true),
                                child: Text(tr('允许')),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Icon(
                        widget.listening
                            ? Icons.graphic_eq_rounded
                            : Icons.mic_off_outlined,
                        size: 16,
                        color: widget.listening ? colors.accent : colors.muted,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: TextField(
                          controller: _input,
                          minLines: 1,
                          maxLines: 3,
                          textInputAction: TextInputAction.send,
                          onSubmitted: (_) => _submit(),
                          style: TextStyle(fontSize: 13.5, color: colors.text),
                          decoration: InputDecoration(
                            isDense: true,
                            hintText: tr('直接说话，或输入一句话…'),
                            hintStyle: TextStyle(
                              fontSize: 13,
                              color: colors.muted,
                            ),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                              borderSide: BorderSide(color: colors.border),
                            ),
                            enabledBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                              borderSide: BorderSide(color: colors.border),
                            ),
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 10,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      IconButton(
                        tooltip: tr('发送'),
                        onPressed: _submit,
                        icon: PupuIcon(
                          PupuSymbol.send,
                          size: 17,
                          color: colors.onAccent,
                        ),
                        style: IconButton.styleFrom(
                          backgroundColor: colors.text,
                          shape: const CircleBorder(),
                          minimumSize: const Size(32, 32),
                        ),
                      ),
                    ],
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

class _Pulse extends StatefulWidget {
  const _Pulse({required this.active, required this.colors});
  final bool active;
  final PupuColors colors;

  @override
  State<_Pulse> createState() => _PulseState();
}

class _PulseState extends State<_Pulse> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(
    opacity: Tween(begin: 0.45, end: 1.0).animate(_controller),
    child: Container(
      width: 9,
      height: 9,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: widget.active
            ? const Color(0xFF34C759)
            : widget.colors.muted,
      ),
    ),
  );
}
