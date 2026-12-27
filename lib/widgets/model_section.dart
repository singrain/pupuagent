import '../l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';
import 'model_setup_dialog.dart';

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
  const ModelSection({
    super.key,
    required this.harness,
    this.onAdd,
    this.windows = false,
  });
  final bool windows;
  final CompanionHarness harness;

  /// "+ Connect a new model" at the end of the list.
  ///
  /// Models used to have two entries (a set model row + a list). Now only the list,
  /// with new at the tail.
  final VoidCallback? onAdd;

  @override
  State<ModelSection> createState() => _ModelSectionState();
}

class _ModelSectionState extends State<ModelSection> {
  List<Map<String, dynamic>> _profiles = [];
  String? _error;
  String? _switching;
  String? _removing;
  bool _loading = true;
  bool _loaded = false;
  int _generation = 0;
  /// Helper model (connected model id); empty means same as main.
  String _helperProfileId = '';
  /// Optional dedicated Live model; empty means same as main unless a
  /// dedicated realtime config is stored below.
  String _liveProfileId = '';
  Map<String, dynamic>? _liveDedicated;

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
    // The helper model comes with the list, not a second request: a late or failed one
    // showed same as main.
    try {
      final state = await widget.harness.modelProfiles();
      if (!mounted || generation != _generation) return;
      final helperId = (state['helperProfileId'] as String?)?.trim() ?? '';
      final liveId = (state['liveProfileId'] as String?)?.trim() ?? '';
      Map<String, dynamic>? dedicated;
      try {
        final raw = (state['liveModelConfig'] as String?)?.trim() ?? '';
        if (raw.isNotEmpty) {
          final decoded = jsonDecode(raw);
          if (decoded is Map) dedicated = Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}
      setState(() {
        _helperProfileId = helperId;
        _liveProfileId = liveId;
        _liveDedicated = dedicated;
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

  /// Forget a profile. Confirm first (address, model, key must be re-entered).
  ///
  /// The current one cannot be deleted: there would be no current model and chat stops.
  /// Switch to another profile first, then delete this one.
  Future<void> _remove(Map<String, dynamic> profile) async {
    if (_switching != null || _removing != null) return;
    final id = profile['id'] as String?;
    if (id == null || id.isEmpty) return;
    if (profile['current'] == true) {
      setState(() => _error = tr("正在用的这个不能删。先切到另一个，再来删它。"));
      return;
    }
    final model = (profile['model'] as String?) ?? '';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("删掉这个模型设置？")),
        content: Text(
          widget.windows ? model : tr("只会从列表里拿掉“{0}”，系统钥匙串里的密钥不动。下次要用得重新填一遍。", [model.isEmpty ? tr("未命名模型") : model]),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(tr("取消")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(tr("删掉")),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _removing = id;
      _error = null;
    });
    try {
      await widget.harness.forgetModelProfile(id);
      if (!mounted) return;
      setState(() => _removing = null);
      await _load();
    } catch (error) {
      if (!mounted) return;
      // The backend also refuses deleting the current one; this early check saves the request.
      final inUse = error.toString().contains('MODEL_PROFILE_IN_USE');
      setState(() {
        _removing = null;
        _error = inUse
            ? tr("正在用的这个不能删。先切到另一个，再来删它。")
            : tr("没删成功，请重试。");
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
        if (_error != null)
          Padding(
            // Embedded in a zero-padding panel: each block brings its own horizontal padding.
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(_error!, style: PupuType.hint(context).copyWith(color: colors.error)),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(onPressed: _load, child: Text(tr("重试"))),
                ),
              ],
            ),
          ),
        if (!_loading && _profiles.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
            child: Text(
              tr("还没有设置过模型。点下面的「连接新模型」连好一个，之后就会一直留在这里。"),
              style: PupuType.hint(context),
            ),
          ),
        for (final profile in _profiles)
          Padding(
            padding: EdgeInsets.zero,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _row(context, profile),
                // Hairlines between rows, not a rounded box per row — the panel is already one.
                Divider(
                  height: 1,
                  thickness: 1,
                  indent: 16,
                  endIndent: 16,
                  color: colors.border,
                ),
              ],
            ),
          ),
        // New sits after the list, not a separate entry: one place for models.
        if (widget.onAdd != null)
          PupuNavigationTile(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            leading: const PupuIcon(PupuSymbol.plus, size: 17),
            title: Text(tr("连接新模型"), style: PupuType.label(context)),
            onTap: widget.onAdd,
          ),
        // The helper may use a cheaper model; only within the same service (another
        // service needs another key).
        Divider(height: 1, thickness: 1, indent: 16, endIndent: 16, color: colors.border),
        PupuNavigationTile(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          leading: const PupuIcon(PupuSymbol.spark, size: 17),
          title: Text(tr("分身用的模型"), style: PupuType.label(context)),
          subtitle: Text(
            _helperModelLabel,
            style: PupuType.hint(context),
          ),
          onTap: _pickHelperModel,
        ),
        if (!widget.windows) ...[
          Divider(height: 1, thickness: 1, indent: 16, endIndent: 16, color: colors.border),
          PupuNavigationTile(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            leading: const PupuIcon(PupuSymbol.mic, size: 17),
            title: Text(tr("Live 用的模型"), style: PupuType.label(context)),
            subtitle: Text(_liveModelLabel, style: PupuType.hint(context)),
            onTap: _pickLiveModel,
          ),
        ],
        if (!widget.windows && _profiles.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 12),
            child: Text(
              tr("密钥按服务分别保存在系统钥匙串里；这里只记录你选过什么。"),
              style: PupuType.hint(context),
            ),
          ),
      ],
    );
  }

  /// Pick the helper model from connected ones — no typing (a typo would silently
  ///
  /// fall back). Same service only: it uses the main key.
  Future<void> _pickHelperModel() async {
    final chosen = await showDialog<String>(
      context: context,
      builder: (dialogContext) => SimpleDialog(
        title: Text(tr("分身用的模型")),
        children: [
          _helperChoice(
            dialogContext,
            value: '',
            label: tr("跟主对话一样"),
            selected: _helperProfileId.isEmpty,
          ),
          // Any connected model can be chosen now; its own key is fetched and handed to the backend.
          for (final item in _profiles)
            _helperChoice(
              dialogContext,
              value: item['id'] as String? ?? '',
              label: '${item['model'] ?? ''}${item['current'] == true ? ' · ${tr("主对话在用")}' : ''}',
              selected: (item['id'] as String? ?? '') == _helperProfileId,
            ),
        ],
      ),
    );
    if (chosen == null || !mounted) return;
    try {
      // Another endpoint needs its own key, or the request silently hits the wrong one.
      String? key;
      if (chosen.isNotEmpty) {
        for (final item in _profiles) {
          if ((item['id'] as String? ?? '') != chosen) continue;
          final account = item['account'] as String?;
          if (account != null && account.isNotEmpty) key = await widget.harness.keyFor(account);
          break;
        }
        // No key, no save: otherwise the UI says set while the backend falls back to main.
        if (key == null || key.isEmpty) {
          if (mounted) setState(() => _error = tr("这个模型的密钥没取到，分身用不了它"));
          return;
        }
      }
      await widget.harness.setUiPref('helperProfileId', chosen);
      await widget.harness.setHelperProfile(profileId: chosen, key: key);
      if (mounted) {
        setState(() {
          _helperProfileId = chosen;
          _error = null;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _error = tr("模型列表暂时没读到，请重试。"));
    }
  }

  Future<void> _pickLiveModel() async {
    final dedicated = _liveDedicated;
    final chosen = await showDialog<String>(
      context: context,
      builder: (dialogContext) => SimpleDialog(
        title: Text(tr("Live 用的模型")),
        children: [
          _helperChoice(
            dialogContext,
            value: '__main__',
            label: tr("跟主对话一样"),
            selected: _liveProfileId.isEmpty && dedicated == null,
          ),
          if (dedicated != null)
            _helperChoice(
              dialogContext,
              value: '__dedicated__',
              label: '${dedicated['model'] ?? ''} · ${tr("Live 专用")}',
              selected: _liveProfileId.isEmpty,
            ),
          for (final item in _profiles)
            _helperChoice(
              dialogContext,
              value: item['id'] as String? ?? '',
              label: '${item['model'] ?? ''}${item['current'] == true ? ' · ${tr("主对话在用")}' : ''}',
              selected: (item['id'] as String? ?? '') == _liveProfileId,
            ),
          _helperChoice(
            dialogContext,
            value: '__connect__',
            label: tr("连接 Live 专用模型"),
            selected: false,
          ),
        ],
      ),
    );
    if (chosen == null || !mounted) return;
    if (chosen == '__connect__') {
      final connected = await ModelSetupDialog.show(context, widget.harness, forLive: true);
      if (connected == true && mounted) await _load();
      return;
    }
    if (chosen == '__dedicated__') {
      try {
        await widget.harness.setUiPref('liveProfileId', '');
        if (mounted) setState(() => _error = null);
      } catch (_) {}
      return;
    }
    if (chosen == '__main__') {
      try {
        await widget.harness.setUiPref('liveProfileId', '');
        await widget.harness.setUiPref('liveModelConfig', '');
        await widget.harness.setUiPref('liveModelAccount', '');
        if (mounted) {
          setState(() {
            _liveProfileId = '';
            _liveDedicated = null;
            _error = null;
          });
        }
      } catch (_) {
        if (mounted) setState(() => _error = tr("模型列表暂时没读到，请重试。"));
      }
      return;
    }
    if (chosen.isNotEmpty) {
      String? key;
      for (final item in _profiles) {
        if ((item['id'] as String? ?? '') != chosen) continue;
        final account = item['account'] as String?;
        if (account != null && account.isNotEmpty) key = await widget.harness.keyFor(account);
        break;
      }
      if (key == null || key.isEmpty) {
        if (mounted) setState(() => _error = tr("这个模型的密钥没取到，Live 用不了它"));
        return;
      }
    }
    try {
      await widget.harness.setUiPref('liveProfileId', chosen);
      await widget.harness.setUiPref('liveModelConfig', '');
      await widget.harness.setUiPref('liveModelAccount', '');
      if (mounted) {
        setState(() {
          _liveProfileId = chosen;
          _liveDedicated = null;
          _error = null;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _error = tr("模型列表暂时没读到，请重试。"));
    }
  }

  String get _liveModelLabel {
    if (_liveProfileId.isEmpty) {
      final dedicated = _liveDedicated;
      if (dedicated != null) return '${dedicated['model'] ?? ''} · ${tr("Live 专用")}';
      return tr("跟主对话一样");
    }
    for (final item in _profiles) {
      if ((item['id'] as String? ?? '') == _liveProfileId) return '${item['model'] ?? ''}';
    }
    return tr("跟主对话一样");
  }

  /// One option in the dialog, marked when selected — otherwise the outer row is a guess.
  Widget _helperChoice(
    BuildContext dialogContext, {
    required String value,
    required String label,
    required bool selected,
  }) {
    final colors = PupuColors.of(context);
    return SimpleDialogOption(
      onPressed: () => Navigator.pop(dialogContext, value),
      child: Row(
        children: [
          SizedBox(
            width: 18,
            child: selected ? PupuIcon(PupuSymbol.check, size: 14, color: colors.accent) : null,
          ),
          Expanded(child: Text(label, overflow: TextOverflow.ellipsis)),
        ],
      ),
    );
  }

  /// Which model name the helper uses now; empty or unknown means follow.
  String get _helperModelLabel {
    if (_helperProfileId.isEmpty) return tr("跟主对话一样");
    for (final item in _profiles) {
      if ((item['id'] as String? ?? '') == _helperProfileId) return '${item['model'] ?? ''}';
    }
    return tr("跟主对话一样");
  }

  Widget _row(BuildContext context, Map<String, dynamic> profile) {    final colors = PupuColors.of(context);
    final id = profile['id'] as String? ?? '';
    final current = profile['current'] == true;
    final busy = _switching == id;
    final removing = _removing == id;
    final model = (profile['model'] as String?) ?? '';
    return Material(
      // Mark the current one with a tint, not a border: borders belong to the panel.
      color: current ? colors.selected : Colors.transparent,
      child: InkWell(
        onTap: current || _switching != null ? null : () => _switch(profile),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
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
              if (busy || removing)
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              else ...[
                // The row itself switches; delete must be a separate button — two actions in one gesture mis-fire.
                IconButton(
                  tooltip: tr("删掉"),
                  visualDensity: VisualDensity.compact,
                  onPressed: _switching != null ? null : () => _remove(profile),
                  icon: PupuIcon(PupuSymbol.trash, size: 15, color: colors.muted),
                ),
                if (current)
                  Text(
                    tr("使用中"),
                    style: PupuType.hint(context).copyWith(color: colors.text),
                  )
                else
                  PupuIcon(
                    PupuSymbol.chevronRight,
                    size: 16,
                    color: colors.muted,
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
