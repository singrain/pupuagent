import '../l10n/pupu_localizations.dart';

import 'dart:async';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// The model setups the user has completed, each one clickable.
///
/// Lives inside the settings page rather than behind its own route: switching is a data
/// operation with nothing to show but the list, and a separate page would need its own back
/// handling for no gain. Nothing is sent to the model and no turn starts, so the chat draft
/// survives the tap.
///
/// The key is read from the system keychain at tap time and never kept here. A setup that was
/// remembered but whose key is gone says so, instead of failing later against the service.
class ModelSection extends StatefulWidget {
  const ModelSection({super.key, required this.harness});
  final CompanionHarness harness;
  @override
  State<ModelSection> createState() => _ModelSectionState();
}

class _ModelSectionState extends State<ModelSection> {
  List<Map<String, dynamic>> _profiles = [];
  String? _error;
  String? _switching;
  bool _loading = true;
  bool _loaded = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _loading = !_loaded;
      _error = null;
    });
    try {
      final state = await widget.harness.modelProfiles();
      if (!mounted || generation != _generation) return;
      setState(() {
        _profiles = [
          for (final item in (state['profiles'] as List? ?? const []))
            if (item is Map) Map<String, dynamic>.from(item),
        ];
        _loading = false;
        _loaded = true;
      });
    } catch (_) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loading = false;
        _error = tr("模型列表暂时没读到，请重试。");
      });
    }
  }

  Future<void> _switch(Map<String, dynamic> profile) async {
    if (_switching != null) return;
    final id = profile['id'] as String?;
    if (id == null || id.isEmpty) return;
    setState(() {
      _switching = id;
      _error = null;
    });
    try {
      final account = profile['account'] as String?;
      final key = account == null || account.isEmpty
          ? null
          : await widget.harness.keyFor(account);
      if (key == null || key.isEmpty) {
        if (!mounted) return;
        setState(() {
          _switching = null;
          _error = tr("这个服务没有可用的密钥，重新设置一次就好。");
        });
        return;
      }
      final result = await widget.harness.switchModel(id, key);
      if (!mounted) return;
      if (result == null) {
        setState(() {
          _switching = null;
          _error = tr("没有切换成功，请稍后重试。");
        });
        return;
      }
      await _load();
      if (!mounted) return;
      setState(() => _switching = null);
    } catch (error) {
      if (!mounted) return;
      // A refused switch and a dead key both arrive here, and they need different words: one is
      // "wait a moment", the other is "set it up again".
      final reason = error.toString();
      setState(() {
        _switching = null;
        _error = reason.contains('MODEL_BUSY')
            ? tr("Pupu 正在做任务，完成后再切换；当前任务会继续。")
            : reason.contains('MODEL_KEY_MISSING')
            ? tr("这个服务没有可用的密钥，重新设置一次就好。")
            : tr("这个密钥没能连上服务，可能已经失效。可以重新设置一次。");
      });
    }
  }

  /// The service, not the model: two setups sharing an endpoint share a key, and showing the
  /// host is what tells them apart when the model names are similar.
  String _service(Map<String, dynamic> profile) {
    final baseUrl = profile['baseUrl'] as String?;
    if (baseUrl == null || baseUrl.isEmpty) {
      return (profile['provider'] as String?) ?? '';
    }
    return Uri.tryParse(baseUrl)?.host ?? baseUrl;
  }

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    return Column(
      key: const ValueKey('model-section'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_loading) const LinearProgressIndicator(),
        if (_error != null) ...[
          Text(_error!, style: PupuType.hint(context).copyWith(color: colors.error)),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(onPressed: _load, child: Text(tr("重试"))),
          ),
        ],
        if (!_loading && _profiles.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Text(
              tr("还没有设置过模型。用上面的「设置模型」连好一个，之后就会一直留在这里。"),
              style: PupuType.hint(context),
            ),
          ),
        for (final profile in _profiles)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _row(context, profile),
          ),
        if (_profiles.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Text(
              tr("密钥按服务分别保存在系统钥匙串里；这里只记录你选过什么。"),
              style: PupuType.hint(context),
            ),
          ),
      ],
    );
  }

  Widget _row(BuildContext context, Map<String, dynamic> profile) {
    final colors = PupuColors.of(context);
    final id = profile['id'] as String? ?? '';
    final current = profile['current'] == true;
    final busy = _switching == id;
    final model = (profile['model'] as String?) ?? '';
    return Material(
      color: current ? colors.selected : colors.panel,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: current || _switching != null ? null : () => _switch(profile),
        child: Container(
          decoration: BoxDecoration(
            border: Border.all(color: colors.border),
            borderRadius: BorderRadius.circular(12),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      model.isEmpty ? tr("未命名模型") : model,
                      style: PupuType.label(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      _service(profile),
                      style: PupuType.hint(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              if (busy)
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              else if (current)
                Text(
                  tr("使用中"),
                  style: PupuType.hint(context).copyWith(color: colors.text),
                )
              else
                PupuIcon(PupuSymbol.chevronRight, size: 16, color: colors.muted),
            ],
          ),
        ),
      ),
    );
  }
}
