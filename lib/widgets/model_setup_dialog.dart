import 'dart:async';

import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// Traditional form-style model setup.
///
/// Some people just want to fill it all in and press OK in one go.
/// Same goal: saving equals switching, no second trip to the list.
class ModelSetupDialog extends StatefulWidget {
  const ModelSetupDialog({
    super.key,
    required this.harness,
    this.forLive = false,
  });
  final CompanionHarness harness;

  /// When true, connect a dedicated native realtime model for Live only
  /// instead of replacing the main chat model.
  final bool forLive;

  /// True means connected and switched.
  static Future<bool?> show(
    BuildContext context,
    CompanionHarness harness, {
    bool forLive = false,
  }) => showDialog<bool>(
    context: context,
    builder: (_) => Dialog(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: SingleChildScrollView(
          child: ModelSetupDialog(harness: harness, forLive: forLive),
        ),
      ),
    ),
  );

  @override
  State<ModelSetupDialog> createState() => _ModelSetupDialogState();
}

/// Provider catalogue. Ids must match providers in harness/agent/companion.mjs:
/// otherwise a saved provider is an unknown name in chat.
const _providers = [
  ('deepseek', 'DeepSeek'),
  ('openai', 'OpenAI'),
  ('anthropic', 'Claude'),
  ('google', 'Gemini'),
  ('openrouter', 'OpenRouter'),
  ('pupu-custom', '自定义服务'),
];

class _ModelSetupDialogState extends State<ModelSetupDialog> {
  final _baseUrl = TextEditingController();
  final _model = TextEditingController();
  final _key = TextEditingController();
  String _provider = 'deepseek';
  String _realtimeProvider = '';
  bool _busy = false;
  String? _error;
  static const _protocols = {
    'openai-completions': 'OpenAI Chat Completions',
    'openai-responses': 'OpenAI Responses',
    'anthropic-messages': 'Anthropic Messages',
    'google-generative-ai': 'Gemini',
  };
  String _api = '';
  String? _detected;
  String? _notice;
  List<String> _names = [];
  Timer? _timer;
  int _revision = 0;

  void _invalidate() {
    _timer?.cancel();
    _revision++;
    _names = [];
    _notice = _detected = _error = null;
  }

  void _keyChanged() {
    if (widget.forLive) return;
    setState(_invalidate);
    if (_key.text.trim().isNotEmpty) {
      _timer = Timer(const Duration(milliseconds: 700), _discover);
    }
  }

  Future<void> _discover() async {
    _timer?.cancel();
    final key = _key.text.trim();
    final url = _baseUrl.text.trim();
    if (_busy || key.isEmpty || (_custom && url.isEmpty)) return;
    final revision = ++_revision;
    setState(() => _notice = tr('正在获取模型列表…'));
    try {
      final result = await widget.harness.discoverModels(
        provider: _provider,
        baseUrl: url,
        key: key,
        api: _api.isEmpty ? null : _api,
      );
      if (!mounted || revision != _revision) return;
      setState(() {
        _names = (result['models'] as List).cast<String>();
        _detected = _protocols[result['api']];
        _notice = _names.isEmpty
            ? _explain(result['error'] ?? 'MODEL_LIST_UNAVAILABLE')
            : tr('已获取 {0} 个模型，可选择或手动填写。', [_names.length]);
      });
    } catch (error) {
      if (mounted && revision == _revision) {
        setState(() => _notice = _explain(error));
      }
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _baseUrl.dispose();
    _model.dispose();
    _key.dispose();
    super.dispose();
  }

  bool get _custom => _provider == 'pupu-custom';

  Future<void> _submit() async {
    final model = _model.text.trim();
    final key = _key.text.trim();
    final baseUrl = _baseUrl.text.trim();
    // Check locally first: an empty field would only return an error code,
    // while the user needs to know which field.
    if (model.isEmpty) {
      setState(() => _error = tr("先填模型名。"));
      return;
    }
    if (key.isEmpty) {
      setState(() => _error = tr("先填 API 密钥。"));
      return;
    }
    if (_custom && baseUrl.isEmpty) {
      setState(() => _error = tr("自定义服务要填接口地址。"));
      return;
    }
    setState(() {
      _invalidate();
      _busy = true;
      _error = null;
    });
    try {
      final result = widget.forLive
          ? await widget.harness.createLiveModel(
              provider: _provider,
              model: model,
              key: key,
              baseUrl: baseUrl,
              api: _custom ? 'openai-completions' : null,
              realtimeProvider: _realtimeProvider,
            )
          : await widget.harness.createModelProfile(
              provider: _provider,
              model: model,
              key: key,
              baseUrl: baseUrl,
              api: _api.isEmpty ? null : _api,
            );
      if (!mounted) return;
      final ok = widget.forLive
          ? (result?['ok'] == true)
          : (result?['switched'] == true);
      if (result == null || !ok) {
        setState(() {
          _busy = false;
          _error = tr("没有连接成功，请检查填的内容。");
        });
        return;
      }
      Navigator.pop(context, true);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = _explain(error);
      });
    }
  }

  /// Say what each failure is; cannot connect for everything leaves only trial and error.
  String _explain(Object error) {
    final text = error.toString();
    if (text.contains('MODEL_BUSY')) return tr("pupu 正在干活，等这一轮结束再换。");
    if (text.contains('MODEL_KEY_MISSING')) return tr("先填 API 密钥。");
    if (text.contains('MODEL_NAME_MISSING')) return tr("先填模型名。");
    if (text.contains('REALTIME_PROVIDER_NOT_SUPPORTED')) {
      return tr("这个模型不是受支持的实时语音模型，请检查模型名或选择实时语音协议。");
    }
    if (text.contains('MODEL_LIST_UNAVAILABLE')) {
      return tr('未获取到模型列表，可手动填写模型名。');
    }
    if (text.contains('MODEL_PROTOCOL')) return tr('接口与协议不匹配，请检查地址和协议。');
    if (text.contains('MODEL_RATE_LIMIT')) return tr('请求过于频繁，请稍后重试。');
    if (text.contains('PUPU_BASE_URL_INVALID')) {
      return tr('请使用不含密钥的 HTTPS API 地址；本机服务也可以用 HTTP。');
    }
    if (text.contains('MODEL_ADDRESS')) return tr('连不上这个地址，检查网络或接口地址。');
    if (text.contains('MODEL_NOT_FOUND')) return tr('这个模型名在服务上找不到，核对一下拼写。');
    if (text.contains('MODEL_AUTH') ||
        text.contains('401') ||
        text.contains('403')) {
      return tr("服务说密钥不对。检查一下有没有复制完整。");
    }
    if (text.contains('404')) return tr("这个模型名在服务上找不到，核对一下拼写。");
    if (text.contains('ENOTFOUND') ||
        text.contains('ETIMEDOUT') ||
        text.contains('fetch failed')) {
      return tr("连不上这个地址，检查网络或接口地址。");
    }
    return tr("验证失败，请检查地址、模型和密钥。");
  }

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.forLive ? tr("连接 Live 专用模型") : tr("连接一个模型"),
            style: PupuType.title(context),
          ),
          const SizedBox(height: 4),
          Text(
            widget.forLive
                ? tr("给 Live 单独配一个实时语音模型，不会改动主对话模型。密钥只存在系统钥匙串里。")
                : tr('可粘贴完整接口地址。填写密钥后会向该服务查询可用模型。'),
            style: PupuType.caption(context),
          ),
          const SizedBox(height: 16),

          Text(tr("服务商"), style: PupuType.label(context)),
          const SizedBox(height: 6),
          PupuSelect<String>(
            icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
            value: _provider,
            items: [
              for (final (id, name) in _providers)
                DropdownMenuItem(
                  value: id,
                  child: Text(id == 'pupu-custom' ? tr('自定义服务') : name),
                ),
              if (widget.forLive)
                const DropdownMenuItem(value: 'qwen', child: Text('Qwen')),
            ],
            onChanged: _busy
                ? null
                : (value) {
                    if (value == null || value == _provider) return;
                    setState(() {
                      _invalidate();
                      _provider = value;
                      _key.clear();
                      _baseUrl.clear();
                      _api = '';
                    });
                  },
          ),
          if (widget.forLive) ...[
            const SizedBox(height: 14),
            Text(tr("实时语音协议"), style: PupuType.label(context)),
            const SizedBox(height: 6),
            PupuSelect<String>(
              icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
              value: _realtimeProvider,
              items: [
                DropdownMenuItem(value: '', child: Text(tr("自动识别"))),
                const DropdownMenuItem(
                  value: 'openai',
                  child: Text('OpenAI Realtime'),
                ),
                const DropdownMenuItem(
                  value: 'gemini',
                  child: Text('Gemini Live'),
                ),
                const DropdownMenuItem(
                  value: 'qwen',
                  child: Text('Qwen Realtime'),
                ),
              ],
              onChanged: (value) {
                if (value != null) setState(() => _realtimeProvider = value);
              },
            ),
          ],
          const SizedBox(height: 14),

          Text(
            _custom ? tr("接口地址（必填）") : tr("接口地址（可留空）"),
            style: PupuType.label(context),
          ),
          const SizedBox(height: 6),
          _field(
            controller: _baseUrl,
            onChanged: (_) => setState(() {
              _invalidate();
              if (!widget.forLive) _key.clear();
              if (_baseUrl.text.trim().isEmpty) _api = '';
            }),
            hint: _custom ? 'https://your-service/v1' : tr("留空就用官方地址"),
          ),
          const SizedBox(height: 14),

          if (!widget.forLive &&
              (_custom || _baseUrl.text.trim().isNotEmpty)) ...[
            Text(tr('接口协议'), style: PupuType.label(context)),
            PupuSelect<String>(
              value: _api,
              icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
              items: [
                DropdownMenuItem(
                  value: '',
                  child: Text(
                    [tr('自动识别'), ?_detected].join(' · '),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                for (final entry in _protocols.entries)
                  DropdownMenuItem(value: entry.key, child: Text(entry.value)),
              ],
              onChanged: _busy
                  ? null
                  : (value) {
                      if (value == null) return;
                      setState(() {
                        _invalidate();
                        _api = value;
                      });
                      if (_key.text.isNotEmpty) _keyChanged();
                    },
            ),
          ],
          Text(tr("API 密钥"), style: PupuType.label(context)),
          const SizedBox(height: 6),
          _field(
            controller: _key,
            hint: 'sk-...',
            obscure: true,
            onChanged: (_) => _keyChanged(),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Text(tr("模型名"), style: PupuType.label(context)),
              const Spacer(),
              if (!widget.forLive)
                TextButton(
                  onPressed:
                      _busy ||
                          _key.text.trim().isEmpty ||
                          (_custom && _baseUrl.text.trim().isEmpty)
                      ? null
                      : _discover,
                  child: Text(tr('获取模型列表')),
                ),
            ],
          ),
          _field(
            controller: _model,
            hint: 'deepseek-v4.1-flash',
            suffix: _names.isEmpty
                ? null
                : PopupMenuButton<String>(
                    tooltip: tr('选择模型'),
                    icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                    onSelected: (name) => _model.text = name,
                    itemBuilder: (_) => [
                      for (final name in _names)
                        PopupMenuItem(
                          value: name,
                          child: Text(name, overflow: TextOverflow.ellipsis),
                        ),
                    ],
                  ),
          ),
          if (_notice != null) Text(_notice!, style: PupuType.caption(context)),

          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(
              _error!,
              style: PupuType.hint(context).copyWith(color: colors.error),
            ),
          ],

          const SizedBox(height: 18),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(
                onPressed: _busy ? null : () => Navigator.pop(context, false),
                child: Text(tr("取消")),
              ),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: _busy ? null : _submit,
                child: _busy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(tr("测试并保存")),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _field({
    required TextEditingController controller,
    required String hint,
    bool obscure = false,
    ValueChanged<String>? onChanged,
    Widget? suffix,
  }) => TextField(
    controller: controller,
    enabled: !_busy,
    onChanged: onChanged,
    obscureText: obscure,
    autocorrect: false,
    enableSuggestions: false,
    style: PupuType.body(context),
    decoration: InputDecoration(
      isDense: true,
      suffixIcon: suffix,
      hintText: hint,
      hintStyle: PupuType.hint(context)
          .copyWith(color: PupuColors.of(context).muted),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: PupuColors.of(context).border),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
    ),
  );
}
