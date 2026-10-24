import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';
import 'remote_settings.dart';

class AbilityCenter extends StatefulWidget {
  const AbilityCenter({super.key, required this.harness, this.onManage});
  final CompanionHarness harness;
  final ValueChanged<String>? onManage;
  @override
  State<AbilityCenter> createState() => _AbilityCenterState();
}

class _AbilityCenterState extends State<AbilityCenter> {
  Map<String, dynamic>? _state;
  String? _error;
  bool _busy = false;
  @override
  void initState() {
    super.initState();
    _load();
  }

  String _failure(Object error) {
    final text = error.toString();
    if (text.contains('ABILITY_BUSY')) return 'Pupu 正在做任务，完成后再调整开关；当前任务会继续。';
    if (text.contains('ABILITY_STATE_CHANGED')) return '另一端修改了能力设置，请刷新后再试。';
    return '能力设置未完成，请刷新核对后重试。';
  }

  Future<void> _load() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final state = await widget.harness.abilityControl();
      if (mounted) setState(() => _state = state);
    } catch (error) {
      if (mounted) setState(() => _error = _failure(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggle(Map<String, dynamic> item, bool enabled) async {
    if (!enabled) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text('关闭${item['title']}？'),
          content: Text(item['impact'] as String),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('保留开启'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('关闭能力'),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted) return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final state = await widget.harness.abilityControl(
        action: 'set',
        id: item['id'],
        enabled: enabled,
        revision: _state!['revision'] as int,
        confirmImpact: !enabled,
      );
      if (mounted) setState(() => _state = state);
    } catch (error) {
      if (mounted) setState(() => _error = _failure(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Material(
    color: Colors.transparent,
    child: SingleChildScrollView(
      key: const ValueKey('ability-center-scroll'),
      padding: const EdgeInsets.only(bottom: 16),
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const Expanded(child: Text('能力中心', style: PupuType.title)),
                  TextButton(
                    onPressed: _busy ? null : _load,
                    child: const Text('刷新'),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              const Text(
                '选择 Pupu 能帮你做的事。开启能力不会自动授予权限，用到时再确认。',
                style: PupuType.hint,
              ),
              if (_busy)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 8),
                  child: LinearProgressIndicator(minHeight: 2),
                ),
              if (_error != null) PupuHint(_error!, tone: PupuTone.error),
              if (_state != null && (_state!['items'] as List).isEmpty)
                const PupuHint('当前连接未提供能力目录，请确认后台已更新后刷新。'),
              for (final raw in (_state?['items'] as List? ?? []))
                _card(Map<String, dynamic>.from(raw as Map)),
              const SizedBox(height: 16),
              const Text('连接方式', style: PupuType.section),
              const SizedBox(height: 8),
              const Text('手机远程连接单独管理，不会因为开启能力而自动对外开放。', style: PupuType.hint),
              const SizedBox(height: 8),
              RemoteSettings(harness: widget.harness),
            ],
          ),
        ),
      ),
    ),
  );
  Widget _card(Map<String, dynamic> item) => Container(
    margin: const EdgeInsets.only(top: 12),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: PupuColors.panel,
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: PupuColors.border),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(child: Text(item['title'], style: PupuType.section)),
            Semantics(
              label: '${item['title']}开关',
              child: Switch(
                value: item['enabled'] == true,
                onChanged: _busy ? null : (value) => _toggle(item, value),
              ),
            ),
          ],
        ),
        Text(item['description'], style: PupuType.body),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(item['status'], style: PupuType.hint),
            Text(item['source'], style: PupuType.caption),
            if (item['manage'] != null && widget.onManage != null)
              TextButton.icon(
                onPressed: () => widget.onManage!(item['manage']),
                icon: const PupuIcon(PupuSymbol.chevronRight, size: 14),
                label: Text(
                  item['manage'] == 'memory'
                      ? '查看记忆'
                      : item['manage'] == 'tasks'
                      ? '查看任务'
                      : '管理权限',
                ),
              ),
          ],
        ),
      ],
    ),
  );
}
