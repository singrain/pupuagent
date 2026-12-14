import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../agent/companion_harness.dart';
import 'pupu_icon.dart';
import '../ui/pupu_ui.dart';

class RemoteSettings extends StatefulWidget {
  const RemoteSettings({super.key, required this.harness});
  final CompanionHarness harness;
  @override
  State<RemoteSettings> createState() => _RemoteSettingsState();
}

class _RemoteSettingsState extends State<RemoteSettings> {
  Map<String, dynamic> _state = {};
  String? _error;
  String? _notice;
  bool _busy = false;
  bool _advanced = false;
  final _url = TextEditingController();
  @override
  void initState() {
    super.initState();
    _load('status');
  }

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  Future<void> _load(String action, {String? deviceId}) async {
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      final value = await widget.harness.remoteControl(
        action,
        url: action == 'url' ? _url.text.trim() : null,
        deviceId: deviceId,
      );
      if (!mounted) return;
      setState(() {
        if (action == 'tunnel') _notice = tr("新的连接地址已生成，请复制到浏览器打开。");
        _state = {
          ...value,
          if (value['code'] == null && action != 'disable')
            'code': _state['code'],
          if (value['codeExpires'] == null && action != 'disable')
            'codeExpires': _state['codeExpires'],
        };
      });
    } catch (error) {
      if (mounted) {
        setState(() {
          if (action == 'tunnel') _state['publicURL'] = null;
          // 限流和别的失败不是一回事：前者等一会儿就好，后者要看配置。
          final limited = error.toString().contains('TUNNEL_RATE_LIMITED');
          _error = action == 'tunnel'
              ? (limited
                  ? tr("Cloudflare 的临时隧道被限流了，过几分钟再试。")
                  : tr("临时链接生成失败，旧临时链接已停止，请重试。"))
              : tr("远程连接设置未完成，请稍后重试。");
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 只用来挑个图标：标签里有 iPhone/iPad/Android 就当手机，其余当电脑。
  /// 早期设备没标签，也不去猜，直接当电脑图标——总比一律画成手机强。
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

  @override
  Widget build(BuildContext context) {
    final hint = PupuType.hint(context);
    final enabled = _state['enabled'] == true;
    final devices = (_state['devices'] as List?) ?? [];
    final publicURL = _state['publicURL'] as String?;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SwitchListTile(
          shape: PupuTheme.controlShape,
          contentPadding: const EdgeInsets.symmetric(horizontal: 12),
          title: Text(tr("网页连接"), style: PupuType.section(context)),
          subtitle: Text(tr("用浏览器打开这台 Mac 上的 Pupu，手机、平板、电脑都行。"), style: hint),
          value: enabled,
          onChanged: _busy
              ? null
              : (value) => _load(value ? 'enable' : 'disable'),
        ),
        if (_busy)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 8),
            child: LinearProgressIndicator(minHeight: 2),
          ),
        if (_error != null) PupuHint(_error!, tone: PupuTone.error),
        if (_notice != null) PupuHint(_notice!),
        if (enabled) ...[
          const SizedBox(height: 12),
          Text(tr("连接地址"), style: PupuType.section(context)),
          const SizedBox(height: 6),
          if (publicURL != null)
            SelectableText(
              publicURL,
              style: const TextStyle(fontSize: 12, height: 1.5),
            ),
          Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              TextButton(
                onPressed: _busy ? null : () => _load('tunnel'),
                child: Text(
                  publicURL == null ? tr("生成临时链接") : tr("重新获取临时链接"),
                ),
              ),
              if (publicURL != null)
                TextButton.icon(
                  onPressed: () =>
                      Clipboard.setData(ClipboardData(text: publicURL)),
                  icon: const PupuIcon(PupuSymbol.copy, size: 14),
                  label: Text(tr("复制连接地址")),
                ),
            ],
          ),
          Text(
            tr("在浏览器打开链接，再输入下方配对码。重新获取会使旧临时链接失效；临时地址也可能在重启后变化。"),
            style: hint,
          ),
          const SizedBox(height: 16),
          Text(tr("一次性配对码 · 5 分钟有效"), style: PupuType.section(context)),
          if (_state['code'] != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: SelectableText(
                '${_state['code']}',
                style: const TextStyle(
                  fontSize: 22,
                  letterSpacing: 3,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          TextButton(
            onPressed: _busy ? null : () => _load('pair'),
            child: Text(tr("生成新的配对码")),
          ),
          Text(
            tr("配对时可选择「永久」或「24 小时」，默认永久。永久登录可随时在下方撤销；清除浏览器数据后需要重新配对。"),
            style: hint,
          ),
          if (devices.isNotEmpty) ...[
            const SizedBox(height: 16),
            Row(
              children: [
                Text(tr("已连接的设备"), style: PupuType.section(context)),
                const Spacer(),
                // 重装或清了浏览器数据就会多一条「永久登录」，久了会积一堆。
                // 不给个一次清干净的口子，就只能逐个点。
                if (devices.length > 1)
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => _load('revoke'),
                    child: Text(tr("全部撤销")),
                  ),
              ],
            ),
            for (final device in devices)
              ListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                leading: PupuIcon(
                  _deviceIsMobile(device) ? PupuSymbol.phone : PupuSymbol.monitor,
                  size: 18,
                  color: PupuColors.of(context).muted,
                ),
                title: Text(
                  // 配对时记下了浏览器的自我描述，显示“平台 · 浏览器 · 短 ID”。
                  // 早期记录没这个字段，退回到不报类型，而不是一律叫手机浏览器。
                  [
                    if ('${device['label'] ?? ''}'.isNotEmpty)
                      '${device['label']}',
                    device['id'].toString().substring(0, 8),
                  ].join(' · '),
                  style: const TextStyle(fontSize: 12),
                ),
                subtitle: Text(_deviceSubtitle(device), style: hint),
                trailing: TextButton(
                  onPressed: _busy
                      ? null
                      : () => _load('revoke', deviceId: device['id'] as String),
                  child: Text(tr("撤销")),
                ),
              ),
          ],
          const SizedBox(height: 12),
          Text(
            tr("Mac 需要保持联网、运行 Pupu 且不进入睡眠。首次系统隐私权限仍需在 Mac 开启。"),
            style: hint,
          ),
          const SizedBox(height: 8),
          PupuDisclosure(
            onExpansionChanged: (value) => setState(() => _advanced = value),
            trailing: AnimatedRotation(
              turns: _advanced ? 0.25 : 0,
              duration: const Duration(milliseconds: 160),
              child: const PupuIcon(PupuSymbol.chevronRight, size: 16),
            ),
            title: Text(tr("高级连接设置"), style: const TextStyle(fontSize: 12)),
            children: [
              Text(tr("已有固定域名时，在这里保存 HTTPS 地址。使用临时链接无需填写。"), style: hint),
              const SizedBox(height: 8),
              TextField(
                controller: _url,
                style: PupuType.body(context),
                decoration: InputDecoration(
                  hintText: 'https://…',
                  labelText: tr("自定义连接地址"),
                  isDense: true,
                ),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: _busy ? null : () => _load('url'),
                  child: Text(tr("保存地址")),
                ),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: Text(tr("本机测试地址"), style: hint),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: SelectableText(
                  '${_state['localURL'] ?? ''}',
                  style: hint,
                ),
              ),
            ],
          ),
          TextButton(
            onPressed: _busy ? null : () => _load('status'),
            child: Text(tr("刷新连接状态")),
          ),
        ],
      ],
    );
  }
}
