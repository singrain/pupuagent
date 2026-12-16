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
  const ModelSetupDialog({super.key, required this.harness});
  final CompanionHarness harness;

  /// True means connected and switched.
  static Future<bool?> show(BuildContext context, CompanionHarness harness) =>
      showDialog<bool>(
        context: context,
        builder: (_) => Dialog(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 520),
            child: ModelSetupDialog(harness: harness),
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
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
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
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.harness.createModelProfile(
        provider: _provider,
        model: model,
        key: key,
        baseUrl: baseUrl,
        api: _custom ? 'openai-completions' : null,
      );
      if (!mounted) return;
      if (result == null || result['switched'] != true) {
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
    if (text.contains('401') || text.contains('403')) {
      return tr("服务说密钥不对。检查一下有没有复制完整。");
    }
    if (text.contains('404')) return tr("这个模型名在服务上找不到，核对一下拼写。");
    if (text.contains('ENOTFOUND') || text.contains('ETIMEDOUT') || text.contains('fetch failed')) {
      return tr("连不上这个地址，检查网络或接口地址。");
    }
    return tr("没有连接成功：{0}", [text]);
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
          Text(tr("连接一个模型"), style: PupuType.title(context)),
          const SizedBox(height: 4),
          Text(
            tr("填好这四项就能用。密钥只存在系统钥匙串里，不进聊天记录。"),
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
                DropdownMenuItem(value: id, child: Text(name)),
            ],
            onChanged: (value) {
              if (value != null) setState(() => _provider = value);
            },
          ),
          const SizedBox(height: 14),

          Text(
            _custom ? tr("接口地址（必填）") : tr("接口地址（可留空）"),
            style: PupuType.label(context),
          ),
          const SizedBox(height: 6),
          _field(
            controller: _baseUrl,
            hint: _custom ? 'https://your-service/v1' : tr("留空就用官方地址"),
          ),
          const SizedBox(height: 14),

          Text(tr("模型名"), style: PupuType.label(context)),
          const SizedBox(height: 6),
          _field(controller: _model, hint: 'deepseek-v4.1-flash'),
          const SizedBox(height: 14),

          Text(tr("API 密钥"), style: PupuType.label(context)),
          const SizedBox(height: 6),
          _field(controller: _key, hint: 'sk-...', obscure: true),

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
  }) => TextField(
    controller: controller,
    obscureText: obscure,
    autocorrect: false,
    enableSuggestions: false,
    style: PupuType.body(context),
    decoration: InputDecoration(
      isDense: true,
      hintText: hint,
      hintStyle: PupuType.hint(context).copyWith(color: PupuColors.of(context).muted),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: PupuColors.of(context).border),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
    ),
  );
}
