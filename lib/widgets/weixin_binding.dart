import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

typedef WeixinAction = Future<Map<String, dynamic>> Function(
  String action, {
  String? ticket,
  String? verification,
});

class WeixinBinding extends StatefulWidget {
  const WeixinBinding({
    super.key,
    required this.status,
    required this.action,
    this.onRefresh,
  });
  final Map<String, dynamic>? status;
  final WeixinAction action;
  final VoidCallback? onRefresh;
  @override
  State<WeixinBinding> createState() => _WeixinBindingState();
}

class _WeixinBindingState extends State<WeixinBinding> {
  bool busy = false;
  String? error;

  Future<void> change(String action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (action == 'qr') {
        await showDialog<void>(
          context: context,
          builder: (_) => _WeixinScan(action: widget.action),
        );
      } else {
        if (action == 'forget') {
          final confirmed = await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              title: Text(tr('微信'), style: PupuType.label(context)),
              content: Text(tr('忘记后需重新绑定，原会话和提醒不会转到新账号。')),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(context, false),
                  child: Text(tr('取消')),
                ),
                FilledButton(
                  onPressed: () => Navigator.pop(context, true),
                  child: Text(tr('忘记')),
                ),
              ],
            ),
          );
          if (!mounted || confirmed != true) return;
        }
        await widget.action(action);
      }
    } catch (_) {
      if (mounted) error = tr('连接失败，稍后再试。');
    } finally {
      if (mounted) {
        setState(() => busy = false);
        widget.onRefresh?.call();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final entries = widget.status?['channels'];
    final channel = entries is List
        ? entries
              .whereType<Map>()
              .where((c) => c['channelId'] == 'weixin')
              .firstOrNull
        : null;
    final configured = channel?['configured'] == true;
    final enabled = channel?['enabled'] == true;
    final expired = channel?['status'] == 'expired';
    final ready = channel?['modelReady'] != false;
    final status = switch (channel?['status']) {
      'online' => tr('已连接'),
      'connecting' => tr('连接中…'),
      'reconnecting' => tr('正在重试'),
      'disabled' when configured => tr('已停用'),
      _ => tr('未连接'),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const PupuIcon(PupuSymbol.weixin, size: 18),
            const SizedBox(width: 8),
            Text(tr('微信'), style: PupuType.label(context)),
            const SizedBox(width: 8),
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: channel?['status'] == 'online'
                    ? PupuColors.of(context).success
                    : PupuColors.of(context).muted,
              ),
            ),
            const SizedBox(width: 4),
            Text(status, style: PupuType.caption(context)),
            const Spacer(),
            IconButton(
              visualDensity: VisualDensity.compact,
              onPressed: busy ? null : widget.onRefresh,
              icon: const PupuIcon(PupuSymbol.refresh, size: 15),
              tooltip: tr('刷新'),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          expired
              ? tr('登录已过期，请忘记后重新扫码。')
              : !ready
              ? Platform.isWindows ? tr('请先在这台电脑上连接模型。') : tr('请先在这台 Mac 上连接模型。')
              : Platform.isWindows ? tr('用微信扫码，发送语音、图片和文件，接收任务提醒。') : tr('用微信扫码后，可以私聊这台 Mac 上的 Pupu，发送语音、图片和文件，接收任务提醒。'),
          style: PupuType.hint(context),
        ),
        if (error != null || channel?['failed'] == true)
          Text(
            error ?? tr('发送失败'),
            style: TextStyle(
              color: Theme.of(context).colorScheme.error,
              fontSize: 12,
            ),
          ),
        const SizedBox(height: 6),
        Wrap(
          children: [
            if (!configured)
              TextButton.icon(
                onPressed: busy || !ready || channel == null
                    ? null
                    : () => change('qr'),
                icon: const Icon(Icons.qr_code_2, size: 16),
                label: Text(tr('微信扫码连接'), style: PupuType.hint(context)),
              )
            else ...[
              if (!expired)
                TextButton(
                  onPressed: busy || (!enabled && !ready)
                      ? null
                      : () => change(enabled ? 'disconnect' : 'resume'),
                  child: Text(
                    enabled ? tr('断开') : tr('连接'),
                    style: PupuType.hint(context),
                  ),
                ),
              TextButton(
                onPressed: busy ? null : () => change('forget'),
                child: Text(tr('忘记'), style: PupuType.caption(context)),
              ),
            ],
          ],
        ),
      ],
    );
  }
}

class _WeixinScan extends StatefulWidget {
  const _WeixinScan({required this.action});
  final WeixinAction action;
  @override
  State<_WeixinScan> createState() => _WeixinScanState();
}

class _WeixinScanState extends State<_WeixinScan> {
  final code = TextEditingController();
  late final WeixinAction action = widget.action;
  String? ticket, error;
  Uint8List? image;
  bool verify = false, scanned = false, polling = false, closed = false;

  @override
  void initState() {
    super.initState();
    unawaited(start());
  }

  Future<void> cancel(String id) async {
    try {
      await action('cancel', ticket: id);
    } catch (_) {
      /* Login also expires on its own. */
    }
  }

  void close() {
    closed = true;
    final id = ticket;
    ticket = null;
    if (id != null) unawaited(cancel(id));
  }

  @override
  void dispose() {
    close();
    code.dispose();
    super.dispose();
  }

  Future<void> start() async {
    final old = ticket;
    ticket = null;
    code.clear();
    setState(() {
      image = null;
      error = null;
      verify = false;
      scanned = false;
    });
    try {
      if (old != null) await cancel(old);
      if (closed) return;
      final result = await action('qr');
      final id = result['ticket'] as String;
      if (closed) {
        await cancel(id);
        return;
      }
      ticket = id;
      final uri = UriData.parse(result['image'] as String);
      if (uri.mimeType != 'image/png') throw const FormatException();
      setState(() => image = uri.contentAsBytes());
      await poll();
    } catch (_) {
      if (!closed) setState(() => error = tr('连接失败，稍后再试。'));
    }
  }

  Future<void> poll([String? digits]) async {
    if (polling ||
        closed ||
        ticket == null ||
        (verify && (digits == null || digits.isEmpty))) {
      return;
    }
    setState(() {
      polling = true;
      verify = false;
    });
    try {
      while (!closed) {
        final result = await action(
          'poll',
          ticket: ticket,
          verification: digits,
        );
        digits = null;
        if (!mounted || closed) return;
        switch (result['status']) {
          case 'ok':
            ticket = null;
            closed = true;
            Navigator.pop(context);
            return;
          case 'need_verifycode':
            code.clear();
            setState(() => verify = true);
            return;
          case 'scaned':
            setState(() => scanned = true);
          case 'wait':
            break;
          default:
            setState(() => error = tr('二维码已失效，请刷新后重试。'));
            return;
        }
        await Future<void>.delayed(const Duration(milliseconds: 800));
      }
    } catch (_) {
      if (!closed) setState(() => error = tr('连接失败，稍后再试。'));
    } finally {
      if (!closed) setState(() => polling = false);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    onPopInvokedWithResult: (didPop, _) {
      if (didPop) close();
    },
    child: AlertDialog(
      scrollable: true,
      title: Text(tr('微信扫码连接'), style: PupuType.label(context)),
      content: SizedBox(
        width: 280,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (error != null)
              Text(error!, style: PupuType.hint(context))
            else if (verify)
              TextField(
                controller: code,
                autofocus: true,
                keyboardType: TextInputType.number,
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(12),
                ],
                decoration: InputDecoration(labelText: tr('输入手机微信显示的数字')),
                onSubmitted: (s) => poll(s),
              )
            else if (image == null)
              const Padding(
                padding: EdgeInsets.all(28),
                child: CircularProgressIndicator(),
              )
            else ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: Image.memory(
                  image!,
                  width: 224,
                  height: 224,
                  filterQuality: FilterQuality.none,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                scanned ? tr('等待你的确认') : tr('仅接受绑定用户的私聊。每个渠道都有独立会话。'),
                style: PupuType.caption(context),
                textAlign: TextAlign.center,
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(tr('取消')),
        ),
        if (error != null)
          FilledButton(onPressed: start, child: Text(tr('刷新'))),
        if (verify)
          FilledButton(onPressed: () => poll(code.text), child: Text(tr('继续'))),
      ],
    ),
  );
}
