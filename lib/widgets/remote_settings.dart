import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../agent/companion_harness.dart';
import '../agent/windows_shell.dart';
import '../l10n/pupu_localizations.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

class RemoteSettings extends StatefulWidget {
  const RemoteSettings({super.key, required this.harness}) : _dialog = false;
  const RemoteSettings.dialog({super.key, required this.harness})
    : _dialog = true;
  final CompanionHarness harness;
  final bool _dialog;

  @override
  State<RemoteSettings> createState() => _RemoteSettingsState();
}

class _RemoteSettingsState extends State<RemoteSettings> {
  final _url = TextEditingController();
  Map<String, dynamic> _state = {};
  String? _error, _notice, _urlError, _copied;
  bool _busy = false, _editing = false, _checking = false;
  Timer? _ticker, _copyTimer;
  int _generation = 0;
  int _elapsed = 0;
  bool get _generating => _state['generating'] == true;

  bool get _enabled => _state['enabled'] == true;
  String? get _address => (_state['publicURL'] ?? _state['checkingURL']) as String?;
  bool get _fixed => _address != null && _state['temporary'] == false;
  List get _devices => (_state['devices'] as List?) ?? [];
  int? get _remaining {
    final expiry = _state['codeExpires'];
    if (expiry is! num) return null;
    return ((expiry - DateTime.now().millisecondsSinceEpoch) / 1000)
        .ceil()
        .clamp(0, 300);
  }

  @override
  void initState() {
    super.initState();
    _load('status');
    _ticker = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!_enabled) return;
      if (_generating) {
        setState(() => _elapsed++);
      } else if (_state['code'] != null && _remaining != null) {
        setState(() {});
      }
      if ((_generating || timer.tick % 5 == 0) && !_busy && !_checking) {
        unawaited(_checkStatus());
      }
    });
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _copyTimer?.cancel();
    _url.dispose();
    super.dispose();
  }

  // Only a matching, unused code can survive a status update. The server
  // deliberately never returns the secret on status requests.
  void _accept(Map<String, dynamic> value) {
    final keep =
        value['enabled'] == true &&
        (!value.containsKey('codeExpires') ||
            value['codeExpires'] != null &&
                value['codeExpires'] == _state['codeExpires']);
    if (!_generating || value['generating'] != true) _elapsed = 0;
    _state = {
      ...value,
      if (keep && value['code'] == null) 'code': _state['code'],
    };
  }

  Future<void> _checkStatus() async {
    final generation = _generation;
    _checking = true;
    try {
      final value = await widget.harness.remoteControl('status');
      if (mounted && generation == _generation) {
        setState(() {
          if (_address != (value['publicURL'] ?? value['checkingURL']) ||
              _state['reconnecting'] != value['reconnecting']) {
            _notice = null;
            if (value['publicURL'] != null) _error = null;
          }
          _accept(value);
        });
      }
    } catch (_) {
      // A missed background refresh shouldn't discard the editor or a valid code.
    } finally {
      _checking = false;
    }
  }

  Future<void> _load(String action, {String? deviceId, String? url}) async {
    if (_busy) return;
    ++_generation;
    setState(() {
      _busy = true;
      if (action == 'tunnel') _elapsed = 0;
      _error = _notice = _urlError = null;
    });
    try {
      final value = await widget.harness.remoteControl(
        action,
        url: url,
        deviceId: deviceId,
      );
      if (!mounted) return;
      setState(() {
        _accept(value);
        if (action == 'tunnel' && value['publicURL'] != null) {
          _notice = tr("新的连接地址已生成，请复制到浏览器打开。");
        }
        if (action == 'url' || action == 'disable' || action == 'tunnel') {
          _editing = false;
          _url.clear();
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        if (action == 'tunnel') {
          final discarded = !_fixed && _address != null;
          if (discarded) _state['publicURL'] = null;
          _error = error.toString().contains('TUNNEL_RATE_LIMITED')
              ? tr("Cloudflare 的临时隧道被限流了，过几分钟再试。")
              : discarded
              ? tr("临时链接生成失败，旧临时链接已停止，请重试。")
              : tr("远程连接设置未完成，请稍后重试。");
        } else if (error.toString().contains('INVALID_PUBLIC_URL')) {
          _urlError = tr("请输入固定的 HTTPS 域名，不含路径、参数或自定义端口。");
        } else {
          _error = tr("远程连接设置未完成，请稍后重试。");
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _confirm(String title, String detail) async {
    final choice = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title, style: PupuType.section(ctx)),
        content: Text(detail, style: PupuType.body(ctx)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(tr("取消")),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(title),
          ),
        ],
      ),
    );
    return mounted && choice == true;
  }

  Future<void> _toggle(bool on) async {
    if (!on &&
        (_devices.isNotEmpty || _address != null || _state['code'] != null)) {
      if (!await _confirm(tr("关闭网页连接"), tr("现有配对码将失效，所有设备都需要重新配对。"))) return;
    }
    await _load(on ? 'enable' : 'disable');
  }

  Future<void> _changeAddress(String? next) async {
    if (next != null && next.isNotEmpty) {
      final uri = Uri.tryParse(next);
      if (uri == null ||
          !uri.isScheme('https') ||
          uri.host.isEmpty ||
          uri.host.endsWith('.trycloudflare.com') ||
          uri.port != 443 ||
          !RegExp(
            r'^https://[^/\\?#@\s]+/?$',
            caseSensitive: false,
          ).hasMatch(next)) {
        setState(() => _urlError = tr("请输入固定的 HTTPS 域名，不含路径、参数或自定义端口。"));
        return;
      }
      if (uri.origin == _address) {
        setState(() => _editing = false);
        return;
      }
    }
    if (_address != null) {
      final label = next == null
          ? (_fixed ? tr("生成临时链接") : tr("重新获取临时链接"))
          : next.isEmpty
          ? tr("移除固定域名")
          : tr("保存地址");
      if (!await _confirm(label, tr("旧地址将停止使用，已连接的设备会断开。"))) return;
    }
    await _load(next == null ? 'tunnel' : 'url', url: next);
  }

  Future<void> _copy(String text) async {
    try {
      await Clipboard.setData(ClipboardData(text: text));
      if (!mounted) return;
      _copyTimer?.cancel();
      setState(() => _copied = text);
      _copyTimer = Timer(
        const Duration(seconds: 2),
        () => setState(() => _copied = null),
      );
    } catch (_) {
      if (mounted) setState(() => _error = tr("复制失败"));
    }
  }

  Future<void> _open(String address) async {
    try {
      if (Platform.isWindows) {
        await WindowsShell.open(address);
        return;
      }
      final result = await Process.run('open', [address]);
      if (result.exitCode != 0) throw StateError('open');
    } catch (_) {
      if (mounted) setState(() => _error = tr("无法打开这个链接"));
    }
  }

  Widget _icon(PupuSymbol icon, String label, VoidCallback? action) =>
      IconButton(
        tooltip: label,
        onPressed: action,
        icon: PupuIcon(icon, size: 16),
        constraints: const BoxConstraints(minHeight: 32, minWidth: 32),
      );

  Widget _value(String text, {bool code = false}) {
    final copied = _copied == text;
    return Row(
      children: [
        Expanded(
          child: SelectionArea(
            child: Text(
              code
                  ? text
                        .replaceAllMapped(
                          RegExp(r'\d{4}(?=\d)'),
                          (m) => '${m[0]} ',
                        )
                        .trim()
                  : text,
              style: code
                  ? PupuType.title(context).copyWith(
                      letterSpacing: 1.4,
                      fontSize: 20,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    )
                  : PupuType.label(context),
            ),
          ),
        ),
        if (!code) _icon(PupuSymbol.globe, tr("打开网页"), () => _open(text)),
        _icon(
          copied ? PupuSymbol.check : PupuSymbol.copy,
          copied
              ? tr("已复制")
              : code
              ? tr("复制配对码")
              : tr("复制连接地址"),
          () => _copy(text),
        ),
      ],
    );
  }

  bool _deviceIsMobile(Map device) =>
      RegExp(r'iPhone|iPad|Android').hasMatch('${device['label'] ?? ''}');

  String _deviceSubtitle(Map device) {
    final parts = <String>[_expiry(device['expires'])];
    final seen = device['lastSeen'];
    if (seen is num) {
      final days = (DateTime.now().millisecondsSinceEpoch - seen) ~/ 86400000;
      if (days >= 1) parts.add(tr("{0} 天前用过", [days]));
    }
    return parts.join(' · ');
  }

  String _expiry(dynamic value) {
    if (value == null) return tr("永久登录 · 可随时撤销");
    if (value is! num) return tr("登录期限未知");
    final time = DateTime.fromMillisecondsSinceEpoch(value.toInt()).toLocal();
    return tr("{0}/{1} {2}:{3} 到期", [
      time.month,
      time.day,
      time.hour.toString().padLeft(2, '0'),
      time.minute.toString().padLeft(2, '0'),
    ]);
  }

  Widget _addressPanel() {
    final hint = PupuType.hint(context);
    final reconnecting = _state['reconnecting'] == true;
    final current = reconnecting ? _state['checkingURL'] as String? : _address;
    final local = _state['localURL'] as String?;
    final remaining = _remaining;
    final code = remaining == 0 ? null : _state['code'] as String?;
    final caption = _editing || _fixed
        ? tr("固定域名")
        : current != null
        ? tr("临时链接")
        : tr("连接地址");
    return PupuPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(caption, style: PupuType.section(context)),
          if (!_editing && current != null) _value(current),
          if (_editing) ...[
            const SizedBox(height: 10),
            Text(
              tr("先将域名的 HTTPS 流量转发到下方本机地址，保留原始 Host。Pupu 不会自动创建隧道。"),
              style: hint,
            ),
            if (local != null) _value(local),
            const SizedBox(height: 10),
            TextField(
              controller: _url,
              autofocus: true,
              enabled: !_busy,
              keyboardType: TextInputType.url,
              autocorrect: false,
              enableSuggestions: false,
              style: PupuType.body(context),
              decoration: InputDecoration(
                labelText: tr("自定义连接地址"),
                hintText: 'https://pupu.example.com',
                errorText: _urlError,
                errorMaxLines: 3,
                isDense: true,
              ),
              onChanged: (_) {
                if (_urlError != null) setState(() => _urlError = null);
              },
              onSubmitted: (value) {
                if (value.trim().isNotEmpty) _changeAddress(value.trim());
              },
            ),
            const SizedBox(height: 8),
            Wrap(
              alignment: WrapAlignment.end,
              spacing: 6,
              children: [
                if (_fixed)
                  TextButton(
                    onPressed: _busy ? null : () => _changeAddress(''),
                    child: Text(
                      tr("移除固定域名"),
                      style: TextStyle(color: PupuColors.of(context).error),
                    ),
                  ),
                TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() => _editing = false),
                  child: Text(tr("取消")),
                ),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: _url,
                  builder: (_, value, child) => FilledButton(
                    onPressed: _busy || value.text.trim().isEmpty
                        ? null
                        : () => _changeAddress(value.text.trim()),
                    child: Text(tr("保存地址")),
                  ),
                ),
              ],
            ),
          ] else ...[
            const SizedBox(height: 4),
            Text(
              _generating
                  ? tr("正在申请临时链接…已等待 {0} 秒", [_elapsed.toString()])
                  : _state['rateLimited'] == true
                  ? tr("Cloudflare 的临时隧道被限流了，过几分钟再试。")
                  : _state['generationFailed'] == true
                  ? tr("临时链接生成失败，正在等待自动重试。")
                  : reconnecting && current != null
                  ? tr("临时地址已生成，公网访问尚未验证。可以先在另一台设备上试用。")
                  : reconnecting
                  ? tr("正在检查公网连接，恢复后会自动显示可用地址。")
                  : _fixed
                  ? Platform.isWindows ? tr("已保存，请打开网页检查转发。") : tr("已保存。请打开网页检查域名是否已转发到这台 Mac。")
                  : tr("临时链接可能在重启后变化。用浏览器打开链接，再输入配对码。"),
              style: hint,
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                if (current == null)
                  FilledButton(
                    onPressed: _busy ? null : () => _changeAddress(null),
                    child: Text(
                      _generating || _state['generationFailed'] == true
                          ? tr("重试")
                          : tr("生成临时链接"),
                    ),
                  ),
                TextButton(
                  onPressed: _busy
                      ? null
                      : () {
                          _url.text = _fixed ? current! : '';
                          setState(() {
                            _urlError = _error = _notice = null;
                            _editing = true;
                          });
                        },
                  child: Text(_fixed ? tr("编辑固定域名") : tr("使用固定域名")),
                ),
                if (current != null)
                  TextButton(
                    onPressed: _busy ? null : () => _changeAddress(null),
                    child: Text(_fixed ? tr("生成临时链接") : tr("重新获取临时链接")),
                  ),
              ],
            ),
          ],
          if (_notice != null) PupuHint(_notice!, tone: PupuTone.success),
          const Divider(height: 26),
          Row(
            children: [
              Expanded(
                child: Text(tr("配对码"), style: PupuType.section(context)),
              ),
              if (code != null && remaining != null) ...[
                const PupuIcon(PupuSymbol.clock, size: 13),
                const SizedBox(width: 5),
                Text(
                  '${remaining ~/ 60}:${(remaining % 60).toString().padLeft(2, '0')}',
                  style: hint.copyWith(
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ],
          ),
          if (code != null) _value(code, code: true),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            children: [
              Text(tr("一次性配对码 · 5 分钟有效"), style: hint),
              TextButton(
                onPressed: _busy ? null : () => _load('pair'),
                child: Text(tr("生成新的配对码")),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _device(Map device) {
    final id = device['id'] as String;
    final label = device['label']?.toString() ?? '';
    final name = [
      if (label.isNotEmpty) label,
      id.length <= 8 ? id : id.substring(0, 8),
    ].join(' · ');
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        children: [
          PupuIcon(
            _deviceIsMobile(device) ? PupuSymbol.phone : PupuSymbol.monitor,
            size: 17,
            color: PupuColors.of(context).secondary,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: PupuType.label(context)),
                Text(_deviceSubtitle(device), style: PupuType.hint(context)),
              ],
            ),
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () async {
                    if (await _confirm(
                      tr("撤销"),
                      tr("撤销后，{0} 需要重新配对。", [name]),
                    )) {
                      await _load('revoke', deviceId: id);
                    }
                  },
            child: Text(tr("撤销")),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    final header = Row(
      children: [
        Expanded(
          child: SwitchListTile(
            dense: true,
            shape: PupuTheme.controlShape,
            contentPadding: EdgeInsets.zero,
            title: Text(tr("网页连接"), style: PupuType.title(context)),
            value: _enabled,
            onChanged: _busy || _state.isEmpty ? null : _toggle,
          ),
        ),
        const SizedBox(width: 10),
        _icon(
          PupuSymbol.refresh,
          tr("刷新连接状态"),
          _busy ? null : () => _load('status'),
        ),
        if (widget._dialog)
          _icon(PupuSymbol.close, tr("关闭"), () => Navigator.pop(context)),
      ],
    );
    final body = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: PupuHint(_error!, tone: PupuTone.error),
          ),
        if (!_enabled) ...[
          Text(
            Platform.isWindows ? tr("用手机或电脑的浏览器打开 Pupu。") : tr("用手机或电脑的浏览器打开这台 Mac 上的 Pupu。"),
            style: PupuType.body(context),
          ),
          const SizedBox(height: 8),
        ] else ...[
          _addressPanel(),
          if (_devices.isNotEmpty) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${tr("已连接的设备")}  ·  ${_devices.length}',
                    style: PupuType.section(context),
                  ),
                ),
                if (_devices.length > 1)
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () async {
                            if (await _confirm(
                              tr("全部撤销"),
                              tr("所有设备都需要重新配对。"),
                            )) {
                              await _load('revoke');
                            }
                          },
                    child: Text(
                      tr("全部撤销"),
                      style: TextStyle(color: colors.error),
                    ),
                  ),
              ],
            ),
            for (final device in _devices) _device(device as Map),
          ],
          const SizedBox(height: 8),
          if (!_editing && _state['localURL'] != null)
            PupuDisclosure(
              title: Text(tr("本机测试地址"), style: PupuType.label(context)),
              children: [_value(_state['localURL'] as String)],
            ),
          const SizedBox(height: 8),
        ],
        Text(
          Platform.isWindows ? tr("请保持电脑联网并运行 Pupu，避免进入睡眠。") : tr("Mac 需要保持联网、运行 Pupu 且不进入睡眠。首次系统隐私权限仍需在 Mac 开启。"),
          style: PupuType.hint(context),
        ),
      ],
    );
    final content = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        header,
        SizedBox(
          height: 2,
          child: _busy || _generating ? const LinearProgressIndicator() : null,
        ),
        const SizedBox(height: 10),
        if (widget._dialog)
          Flexible(child: SingleChildScrollView(child: body))
        else
          body,
      ],
    );
    if (!widget._dialog) return content;
    return Dialog(
      backgroundColor: colors.canvas,
      insetPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 18),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 500, maxHeight: 640),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 18),
          child: content,
        ),
      ),
    );
  }
}
