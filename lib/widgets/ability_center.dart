import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';
import 'remote_settings.dart';

class AbilityCenter extends StatefulWidget {
  const AbilityCenter({
    super.key,
    required this.harness,
    this.onManage,
    this.initialConnectionExpanded = false,
  });
  final bool initialConnectionExpanded;
  final CompanionHarness harness;
  final ValueChanged<String>? onManage;
  @override
  State<AbilityCenter> createState() => _AbilityCenterState();
}

class _AbilityCenterState extends State<AbilityCenter> {
  Map<String, dynamic>? _state;
  String? _error;
  bool _busy = false;
  final _connectionKey = GlobalKey();
  bool _connectionFocused = false;
  @override
  void initState() {
    super.initState();
    _load();
  }

  String _failure(Object error) {
    final text = error.toString();
    if (text.contains('ABILITY_BUSY')) {
      return tr("Pupu 正在做任务，完成后再调整开关；当前任务会继续。");
    }
    if (text.contains('ABILITY_STATE_CHANGED')) return tr("另一端修改了能力设置，请刷新后再试。");
    return tr("能力设置未完成，请刷新核对后重试。");
  }

  Future<void> _load() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final state = await widget.harness.abilityControl();
      if (mounted) {
        setState(() => _state = state);
        if (widget.initialConnectionExpanded && !_connectionFocused) {
          _connectionFocused = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            final target = _connectionKey.currentContext;
            if (mounted && target != null && target.mounted) {
              Scrollable.ensureVisible(
                target,
                alignment: 0,
                duration: const Duration(milliseconds: 180),
              );
            }
          });
        }
      }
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
          title: Text(tr("关闭{0}？", [tr(item['title'])])),
          content: Text(tr(item['impact'] as String)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(tr("保留开启")),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(tr("关闭能力")),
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
              PupuPageHeader(
                title: tr("能力中心"),
                subtitle: tr("让 Pupu 按你的习惯帮忙。权限会在用到时单独确认。"),
                action: IconButton(
                  tooltip: tr("刷新能力"),
                  onPressed: _busy ? null : _load,
                  icon: const PupuIcon(PupuSymbol.refresh, size: 16),
                ),
              ),
              if (_busy)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 8),
                  child: LinearProgressIndicator(minHeight: 2),
                ),
              if (_error != null) PupuHint(_error!, tone: PupuTone.error),
              if (_state != null && (_state!['items'] as List).isEmpty)
                PupuHint(tr("当前连接未提供能力目录，请确认后台已更新后刷新。")),
              for (final group in [
                (tr("日常陪伴"), ['memory', 'network', 'scheduler']),
                (tr("电脑与工作"), ['files', 'commands', 'desktop', 'codex']),
              ]) ...[
                if ((_state?['items'] as List? ?? []).any(
                  (item) => group.$2.contains(item['id']),
                )) ...[
                  PupuSectionLabel(group.$1),
                  PupuPanel(
                    padding: EdgeInsets.zero,
                    margin: const EdgeInsets.only(bottom: 16),
                    child: Column(
                      children: [
                        for (final raw
                            in (_state?['items'] as List? ?? []).where(
                              (item) => group.$2.contains(item['id']),
                            ))
                          _row(Map<String, dynamic>.from(raw as Map)),
                      ],
                    ),
                  ),
                ],
              ],
              // New adapters remain visible even before they have a curated group.
              if ((_state?['items'] as List? ?? []).any(
                (item) => ![
                  'memory',
                  'network',
                  'scheduler',
                  'files',
                  'commands',
                  'desktop',
                  'codex',
                ].contains(item['id']),
              )) ...[
                PupuSectionLabel(tr("更多能力")),
                PupuPanel(
                  padding: EdgeInsets.zero,
                  child: Column(
                    children: [
                      for (final raw in (_state?['items'] as List? ?? []).where(
                        (item) => ![
                          'memory',
                          'network',
                          'scheduler',
                          'files',
                          'commands',
                          'desktop',
                          'codex',
                        ].contains(item['id']),
                      ))
                        _row(Map<String, dynamic>.from(raw as Map)),
                    ],
                  ),
                ),
              ],
              PupuSectionLabel(tr("随身连接")),
              PupuPanel(
                key: _connectionKey,
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                child: PupuDisclosure(
                  initiallyExpanded: widget.initialConnectionExpanded,
                  title: Text(tr("在手机上继续聊天"), style: PupuType.label(context)),
                  trailing: const PupuIcon(PupuSymbol.chevronDown, size: 15),
                  children: [RemoteSettings(harness: widget.harness)],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  PupuSymbol _symbol(String id) => switch (id) {
    'memory' => PupuSymbol.memory,
    'files' => PupuSymbol.folder,
    'commands' => PupuSymbol.terminal,
    'network' => PupuSymbol.globe,
    'desktop' => PupuSymbol.monitor,
    'scheduler' => PupuSymbol.clock,
    _ => PupuSymbol.spark,
  };
  String _purpose(Map<String, dynamic> item) => switch (item['id']) {
    'memory' => tr("记住你的偏好，在需要时想起。"),
    'network' => tr("查天气、搜信息、读网页。"),
    'scheduler' => tr("按时提醒你，或替你办事。"),
    'files' => tr("读取、查找和编辑授权文件。"),
    'commands' => tr("运行命令，协助写代码和验证。"),
    'desktop' => tr("操作 Mac 上的应用和网页。"),
    'codex' => tr("与 Codex 一起完成工作。"),
    _ => tr(item['description'] as String),
  };
  Widget _row(Map<String, dynamic> item) {
    final enabled = item['enabled'] == true;
    final status = (item['status'] as String).replaceAll(
      '已开启 · 使用时检查权限',
      tr("已开启"),
    );
    return Padding(
      key: ValueKey('ability-row-${item['id']}'),
      padding: const EdgeInsets.fromLTRB(14, 14, 10, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 32,
            height: 32,
            margin: const EdgeInsets.only(top: 2),
            decoration: BoxDecoration(
              color: PupuColors.of(context).panel,
              borderRadius: BorderRadius.circular(9),
            ),
            alignment: Alignment.center,
            child: PupuIcon(
              _symbol(item['id']),
              size: 17,
              color: enabled ? PupuColors.of(context).secondary : PupuColors.of(context).disabled,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(tr(item['title']), style: PupuType.section(context)),
                const SizedBox(height: 5),
                Tooltip(
                  message: _purpose(item),
                  child: Text(
                    _purpose(item),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: PupuType.hint(context),
                  ),
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      status,
                      style: PupuType.caption(context).copyWith(
                        color: enabled
                            ? PupuColors.of(context).secondary
                            : PupuColors.of(context).muted,
                      ),
                    ),
                    if (item['source'] != 'Pupu 内置')
                      Text(item['source'], style: PupuType.caption(context)),
                    if (item['manage'] != null && widget.onManage != null)
                      TextButton(
                        onPressed: () => widget.onManage!(
                          item['manage'] == 'permissions'
                              ? 'permissions:${item['id']}'
                              : item['manage'],
                        ),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(28, 26),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 3,
                          ),
                        ),
                        child: Text(
                          item['manage'] == 'memory'
                              ? tr("查看记忆")
                              : item['manage'] == 'tasks'
                              ? tr("查看任务")
                              : tr("管理权限"),
                          style: PupuType.caption(context).copyWith(
                            color: PupuColors.of(context).accent,
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: 6),
          Semantics(
            label: tr("{0}开关", [tr(item['title'])]),
            child: Transform.scale(
              scale: 0.82,
              alignment: Alignment.topRight,
              child: Switch(
                value: enabled,
                onChanged: _busy ? null : (value) => _toggle(item, value),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
