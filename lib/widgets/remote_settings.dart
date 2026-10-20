import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../agent/companion_harness.dart';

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

  @override
  Widget build(BuildContext context) {
    final enabled = _state['enabled'] == true;
    final devices = (_state['devices'] as List?) ?? [];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          '手机远程连接',
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
        ),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('网页连接 Pupu', style: TextStyle(fontSize: 13)),
          subtitle: const Text(
            '配对后可以访问对话、文件和电脑操作。',
            style: TextStyle(fontSize: 12),
          ),
          value: enabled,
          onChanged: _busy
              ? null
              : (value) => _load(value ? 'enable' : 'disable'),
        ),
        if (_busy) const LinearProgressIndicator(),
        if (_error != null)
          Text(_error!, style: const TextStyle(color: Colors.red)),
        if (enabled) ...[
          const Text('本机测试地址', style: TextStyle(fontSize: 12)),
          SelectableText(
            '${_state['localURL'] ?? ''}',
            style: const TextStyle(fontSize: 12),
          ),
          TextButton(
            onPressed: _busy ? null : () => _load('tunnel'),
            child: const Text('生成手机临时链接'),
          ),
          if (_state['publicURL'] != null)
            SelectableText(
              '${_state['publicURL']}',
              style: const TextStyle(fontSize: 12),
            ),
          const SizedBox(height: 12),
          if (_state['code'] != null) ...[
            const Text('一次性配对码 · 5 分钟有效', style: TextStyle(fontSize: 12)),
            SelectableText(
              '${_state['code']}',
              style: const TextStyle(
                fontSize: 22,
                letterSpacing: 3,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
          TextButton(
            onPressed: _busy ? null : () => _load('pair'),
            child: const Text('生成新的配对码'),
          ),
          const Text(
            'Tunnel 的 HTTPS 地址（临时地址或自己的域名）',
            style: TextStyle(fontSize: 12),
          ),
          TextField(
            controller: _url,
            decoration: const InputDecoration(
              hintText: 'https://…',
              isDense: true,
            ),
          ),
          Wrap(
            spacing: 8,
            children: [
              TextButton(
                onPressed: _busy ? null : () => _load('url'),
                child: const Text('保存地址'),
              ),
              TextButton(
                onPressed: _state['publicURL'] == null
                    ? null
                    : () => Clipboard.setData(
                        ClipboardData(text: '${_state['publicURL']}'),
                      ),
                child: const Text('复制连接地址'),
              ),
            ],
          ),
          const Text(
            '手机登录 24 小时有效，可随时撤销设备。首次系统隐私权限仍需在 Mac 开启。Mac 睡眠或离线时无法连接。',
            style: TextStyle(
              fontSize: 12,
              color: Color(0xFF888888),
              height: 1.6,
            ),
          ),
          for (final device in devices)
            ListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: const Text('已配对的设备'),
              subtitle: Text((device['id'] as String).substring(0, 8)),
              trailing: TextButton(
                onPressed: _busy
                    ? null
                    : () => _load('revoke', deviceId: device['id'] as String),
                child: const Text('撤销'),
              ),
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
