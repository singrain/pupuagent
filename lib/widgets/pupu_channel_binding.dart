import 'dart:async';

import 'package:flutter/material.dart';

import '../l10n/pupu_localizations.dart';
import 'pupu_icon.dart';
import '../ui/pupu_ui.dart';

/// One-line panel for WeCom binding: status, connect/disconnect, errors.
/// The secret stays on the Mac and only the last four digits are shown.
class WecomBinding extends StatelessWidget {
  const WecomBinding({
    super.key,
    this.status,
    this.busy = false,
    this.error,
    this.onConnect,
    this.onDisconnect,
    this.onRefresh,
  });

  final Map<String, dynamic>? status;
  final bool busy;
  final String? error;
  final Future<void> Function(String botId, String secret)? onConnect;
  final ValueChanged<bool>? onDisconnect;
  final VoidCallback? onRefresh;

  Map<String, dynamic>? get _channel {
    final list = status?['channels'];
    if (list is! List) return null;
    for (final item in list) {
      if (item is Map && item['channelId'] == 'wecom') {
        return Map<String, dynamic>.from(item);
      }
    }
    return null;
  }

  String _stateText(Map<String, dynamic>? channel) {
    if (channel == null) return tr('未连接');
    if (channel['configured'] != true) return tr('未连接');
    switch ('${channel['status'] ?? ''}') {
      case 'online':
        return tr('已连接');
      case 'connecting':
        return tr('连接中…');
      case 'reconnecting':
        return tr('正在重试');
      case 'disabled':
        return tr('已停用');
      default:
        return tr('未连接');
    }
  }

  bool _online(Map<String, dynamic>? channel) =>
      channel?['status'] == 'online';

  @override
  Widget build(BuildContext context) {
    final channel = _channel;
    final connected = _online(channel);
    final configured = channel?['configured'] == true;
    final stateText = _stateText(channel);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            // Status dot by semantics: green = online, grey = offline; primary turns
            // dark grey and looks the same.
            const PupuIcon(PupuSymbol.wecom, size: 18),
            const SizedBox(width: 8),
            Text(tr('企业微信'), style: PupuType.label(context)),
            const SizedBox(width: 8),
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: connected
                    ? PupuColors.of(context).success
                    : PupuColors.of(context).muted,
              ),
            ),
            const SizedBox(width: 4),
            Text(stateText, style: PupuType.caption(context)),
            const Spacer(),
            if (busy)
              const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 1.6),
              )
            else if (onRefresh != null)
              IconButton(
                visualDensity: VisualDensity.compact,
                onPressed: onRefresh,
                icon: const PupuIcon(PupuSymbol.refresh, size: 15),
                tooltip: tr('刷新'),
              ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          tr('在企业微信后台创建智能机器人，选择「API 模式 → 长连接」，把 BotID 和 Secret 填在这里。Secret 只保存在本机。'),
          style: PupuType.hint(context),
        ),
        const SizedBox(height: 4),
        Text(
          tr('连接后，企业微信里的对话会成为独立会话，并在侧栏标注来源。'),
          style: PupuType.caption(context),
        ),
        if (error != null && error!.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(
            error!,
            style: TextStyle(
              fontSize: 11,
              height: 1.45,
              color: Theme.of(context).colorScheme.error,
            ),
          ),
        ],
        const SizedBox(height: 6),
        Row(
          children: [
            if (!configured || !connected)
              TextButton.icon(
                onPressed: busy || onConnect == null
                    ? null
                    : () => _openDialog(context),
                icon: const PupuIcon(PupuSymbol.plus, size: 15),
                label: Text(tr('连接企业微信'), style: PupuType.hint(context)),
              )
            else
              TextButton(
                onPressed: busy || onDisconnect == null
                    ? null
                    : () => onDisconnect!(false),
                child: Text(tr('断开'), style: PupuType.hint(context)),
              ),
            if (configured)
              TextButton(
                onPressed: busy || onDisconnect == null
                    ? null
                    : () => onDisconnect!(true),
                child: Text(tr('忘记这个机器人'), style: PupuType.caption(context)),
              ),
          ],
        ),
      ],
    );
  }

  Future<void> _openDialog(BuildContext context) async {
    final connect = onConnect;
    if (connect == null) return;
    await showDialog<void>(
      context: context,
      builder: (_) => _WecomDialog(botId: '${_channel?['botId'] ?? ''}',
        onConnect: connect),
    );
  }
}

class _WecomDialog extends StatefulWidget {
  const _WecomDialog({required this.botId, required this.onConnect});

  final String botId;
  final Future<void> Function(String botId, String secret) onConnect;

  @override
  State<_WecomDialog> createState() => _WecomDialogState();
}

class _WecomDialogState extends State<_WecomDialog> {
  late final TextEditingController _botId =
      TextEditingController(text: widget.botId);
  final TextEditingController _secret = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _botId.dispose();
    _secret.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final botId = _botId.text.trim();
    final secret = _secret.text.trim();
    if (botId.isEmpty || secret.isEmpty) {
      setState(() => _error = tr('BotID 和 Secret 都要填'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onConnect(botId, secret);
      if (mounted) Navigator.of(context).pop();
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = tr('没能连上企业微信，检查 BotID 和 Secret 是否正确。');
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(tr('连接企业微信'), style: PupuType.label(context)),
    content: SizedBox(
      width: 380,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            tr('在企业微信后台创建智能机器人，选择「API 模式 → 长连接」，复制 BotID 和 Secret。'),
            style: PupuType.hint(context),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _botId,
            enabled: !_busy,
            decoration: const InputDecoration(
              labelText: 'BotID',
              isDense: true,
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _secret,
            enabled: !_busy,
            obscureText: true,
            decoration: const InputDecoration(
              labelText: 'Secret',
              isDense: true,
            ),
            onSubmitted: (_) => _submit(),
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(
              _error!,
              style: TextStyle(
                fontSize: 11,
                color: Theme.of(context).colorScheme.error,
              ),
            ),
          ],
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: _busy ? null : () => Navigator.of(context).pop(),
        child: Text(tr('取消')),
      ),
      FilledButton(
        onPressed: _busy ? null : _submit,
        child: _busy
            ? const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 1.6),
              )
            : Text(tr('连接')),
      ),
    ],
  );
}
