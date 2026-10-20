import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../agent/companion_harness.dart';
import 'pupu_icon.dart';

class RemoteSettings extends StatefulWidget {
  const RemoteSettings({super.key, required this.harness});
  final CompanionHarness harness;
  @override
  State<RemoteSettings> createState() => _RemoteSettingsState();
}

class _RemoteSettingsState extends State<RemoteSettings> {
  Map<String, dynamic> _state = {};
  String? _error;
  bool _busy = false;
  bool _advanced = false;
  final _url = TextEditingController();
  static const _hint = TextStyle(
    fontSize: 12,
    color: Color(0xFF7B858E),
    height: 1.6,
  );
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
    });
    try {
      final value = await widget.harness.remoteControl(
        action,
        url: action == 'url' ? _url.text.trim() : null,
        deviceId: deviceId,
      );
      if (!mounted) return;
      setState(() {
        _state = {
          ...value,
          if (value['code'] == null && action != 'disable')
            'code': _state['code'],
          if (value['codeExpires'] == null && action != 'disable')
            'codeExpires': _state['codeExpires'],
        };
      });
    } catch (_) {
      if (mounted) setState(() => _error = '远程连接设置未完成，请稍后重试。');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _expiry(dynamic value) {
    if (value == null) return '永久登录 · 可随时撤销';
    if (value is! num) return '登录期限未知';
    final time = DateTime.fromMillisecondsSinceEpoch(value.toInt()).toLocal();
    return '${time.month}/${time.day} ${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')} 到期';
  }

  @override
  Widget build(BuildContext context) {
    final enabled = _state['enabled'] == true;
    final devices = (_state['devices'] as List?) ?? [];
    final publicURL = _state['publicURL'] as String?;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text(
            '手机远程连接',
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
          subtitle: const Text('用手机浏览器，继续和这台 Mac 上的 Pupu 聊天。', style: _hint),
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
        if (_error != null)
          Text(
            _error!,
            style: const TextStyle(fontSize: 12, color: Color(0xFFAA5145)),
          ),
        if (enabled) ...[
          const SizedBox(height: 12),
          const Text(
            '连接地址',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
          ),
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
                child: Text(publicURL == null ? '生成手机临时链接' : '重新获取临时链接'),
              ),
              if (publicURL != null)
                TextButton.icon(
                  onPressed: () =>
                      Clipboard.setData(ClipboardData(text: publicURL)),
                  icon: const PupuIcon(PupuSymbol.copy, size: 14),
                  label: const Text('复制连接地址'),
                ),
            ],
          ),
          const Text('在手机打开链接，再输入下方配对码。临时地址可能在重启后变化。', style: _hint),
          const SizedBox(height: 16),
          const Text(
            '一次性配对码 · 5 分钟有效',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
          ),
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
            child: const Text('生成新的配对码'),
          ),
          const Text(
            '手机配对时可选择「永久」或「24 小时」，默认永久。永久登录可随时在下方撤销；清除浏览器数据后需要重新配对。',
            style: _hint,
          ),
          if (devices.isNotEmpty) ...[
            const SizedBox(height: 16),
            const Text(
              '已连接的设备',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
            ),
            for (final device in devices)
              ListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                leading: const PupuIcon(PupuSymbol.phone, size: 20),
                title: Text(
                  '手机浏览器 · ${device['id'].toString().substring(0, 8)}',
                  style: const TextStyle(fontSize: 12),
                ),
                subtitle: Text(_expiry(device['expires']), style: _hint),
                trailing: TextButton(
                  onPressed: _busy
                      ? null
                      : () => _load('revoke', deviceId: device['id'] as String),
                  child: const Text('撤销'),
                ),
              ),
          ],
          const SizedBox(height: 12),
          const Text(
            'Mac 需要保持联网、运行 Pupu 且不进入睡眠。首次系统隐私权限仍需在 Mac 开启。',
            style: _hint,
          ),
          const SizedBox(height: 8),
          ExpansionTile(
            onExpansionChanged: (value) => setState(() => _advanced = value),
            trailing: AnimatedRotation(
              turns: _advanced ? 0.25 : 0,
              duration: const Duration(milliseconds: 160),
              child: const PupuIcon(PupuSymbol.chevronRight, size: 16),
            ),
            tilePadding: EdgeInsets.zero,
            childrenPadding: const EdgeInsets.only(bottom: 8),
            title: const Text('高级连接设置', style: TextStyle(fontSize: 12)),
            children: [
              const Text('已有固定域名时，在这里保存 HTTPS 地址。使用临时链接无需填写。', style: _hint),
              const SizedBox(height: 8),
              TextField(
                controller: _url,
                style: const TextStyle(fontSize: 12),
                decoration: const InputDecoration(
                  hintText: 'https://…',
                  labelText: '自定义连接地址',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: _busy ? null : () => _load('url'),
                  child: const Text('保存地址'),
                ),
              ),
              const Align(
                alignment: Alignment.centerLeft,
                child: Text('本机测试地址', style: _hint),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: SelectableText(
                  '${_state['localURL'] ?? ''}',
                  style: _hint,
                ),
              ),
            ],
          ),
          TextButton(
            onPressed: _busy ? null : () => _load('status'),
            child: const Text('刷新连接状态'),
          ),
        ],
      ],
    );
  }
}
