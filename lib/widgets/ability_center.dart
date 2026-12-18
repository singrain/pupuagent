import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

class AbilityCenter extends StatefulWidget {
  const AbilityCenter({
    super.key,
    required this.harness,
    this.onManage,
  });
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

  /// User-installed abilities (MCP servers and Skills). Backend marks them
  /// `removable: true` and `source: 'MCP' | 'Skill'`; the old `'外部 MCP'`
  /// label is kept for compatibility with older harness responses.
  bool _isExternalAbility(dynamic raw) {
    if (raw is! Map) return false;
    final source = raw['source']?.toString() ?? '';
    return raw['removable'] == true ||
        source == 'MCP' ||
        source == 'Skill' ||
        source == '外部 MCP';
  }

  List<Map<String, dynamic>> get _externalItems => [
    for (final raw in (_state?['items'] as List? ?? const []))
      if (_isExternalAbility(raw)) Map<String, dynamic>.from(raw as Map),
  ];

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
      }
    } catch (error) {
      if (mounted) setState(() => _error = _failure(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Add an external MCP: a remote URL or a local command — the latter shown
  /// verbatim; it runs on the user's machine.
  Future<void> _addMcp() async {
    final added = await showDialog<bool>(
      context: context,
      builder: (_) => _AddMcpDialog(harness: widget.harness),
    );
    if (added == true) await _load();
  }

  Future<void> _removeMcp(Map<String, dynamic> item) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("移除这个外部能力？")),
        content: Text(tr("{0} 会被断开连接并从能力中心移除，它提供的工具立刻不可用。", [tr(item['title']?.toString() ?? '')])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(tr("取消"))),
          TextButton(onPressed: () => Navigator.pop(context, true), child: Text(tr("移除"))),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() { _busy = true; _error = null; });
    try {
      await widget.harness.mcpControl(action: 'remove', id: item['serverId']?.toString());
      await _load();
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
              // External abilities get their own group: user-installed, switchable and
              // removable; labelled plainly.
              if (_externalItems.isNotEmpty) ...[
                PupuSectionLabel(tr("你安装的能力")),
                PupuPanel(
                  padding: EdgeInsets.zero,
                  margin: const EdgeInsets.only(bottom: 12),
                  child: Column(
                    children: [
                      for (final item in _externalItems) _row(item),
                    ],
                  ),
                ),
              ],
              PupuPanel(
                padding: EdgeInsets.zero,
                margin: const EdgeInsets.only(bottom: 16),
                child: PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.spark, size: 17),
                  title: Text(tr("添加外部能力"), style: PupuType.label(context)),
                  trailing: Text(tr("从官方市场或手动"), style: PupuType.caption(context)),
                  onTap: _busy ? null : _addMcp,
                ),
              ),
              for (final group in [
                (tr("日常陪伴"), ['memory', 'network', 'scheduler']),
                (tr("电脑与工作"), ['files', 'commands', 'desktop', 'codex']),
                // Group by purpose, not source: users look for what do I want to do;
                // the source is a tag in the row.
                (tr("应用与内容"), ['spaces']),
                (tr("工作方式"), ['plan']),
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
                (item) => !_isExternalAbility(item) && ![
                  'memory',
                  'network',
                  'scheduler',
                  'files',
                  'commands',
                  'desktop',
                  'codex',
                  'spaces',
                  'plan',
                ].contains(item['id']),
              )) ...[
                PupuSectionLabel(tr("更多能力")),
                PupuPanel(
                  padding: EdgeInsets.zero,
                  child: Column(
                    children: [
                      for (final raw in (_state?['items'] as List? ?? []).where(
                        (item) => !_isExternalAbility(item) && ![
                          'memory',
                          'network',
                          'scheduler',
                          'files',
                          'commands',
                          'desktop',
                          'codex',
                          'spaces',
                          'plan',
                        ].contains(item['id']),
                      ))
                        _row(Map<String, dynamic>.from(raw as Map)),
                    ],
                  ),
                ),
              ],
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
  /// Source tag for external abilities only; built-ins return null.
  String? _sourceBadgeOf(Map<String, dynamic> item) {
    final source = item['source']?.toString() ?? '';
    return source == 'MCP' || source == 'Skill' ? source : null;
  }

  Widget _sourceBadge(String text) {
    final colors = PupuColors.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
      decoration: BoxDecoration(
        color: colors.panel,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: colors.border),
      ),
      child: Text(
        text,
        style: PupuType.caption(context).copyWith(color: colors.disabled),
      ),
    );
  }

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
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        tr(item['title']),
                        style: PupuType.section(context),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    // Source is a faint tag; built-ins are unlabelled since they are the default.
                    if (_sourceBadgeOf(item) != null) ...[
                      const SizedBox(width: 6),
                      _sourceBadge(_sourceBadgeOf(item)!),
                    ],
                  ],
                ),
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
                    if (item['removable'] == true)
                      TextButton(
                        onPressed: _busy ? null : () => _removeMcp(item),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(28, 26),
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                        ),
                        child: Text(
                          tr("移除"),
                          style: PupuType.caption(context).copyWith(
                            color: PupuColors.of(context).error,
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

/// Add-external-MCP form: URL for remote, command for local (shown verbatim,
/// installed only on confirmation).
class _AddMcpDialog extends StatefulWidget {
  const _AddMcpDialog({required this.harness});
  final CompanionHarness harness;
  @override
  State<_AddMcpDialog> createState() => _AddMcpDialogState();
}

class _AddMcpDialogState extends State<_AddMcpDialog> {
  final _id = TextEditingController();
  final _title = TextEditingController();
  final _url = TextEditingController();
  final _command = TextEditingController();
  final _args = TextEditingController();
  bool _remote = true;
  bool _busy = false;
  String? _error;
  final _search = TextEditingController();
  List<Map<String, dynamic>> _results = const [];
  bool _searching = false;
  String? _searchError;

  @override
  void dispose() {
    _id.dispose();
    _title.dispose();
    _url.dispose();
    _command.dispose();
    _args.dispose();
    _search.dispose();
    super.dispose();
  }

  /// Search the official registry: fills metadata only, never installs.
  Future<void> _runSearch() async {
    final term = _search.text.trim();
    if (term.length < 3) {
      setState(() => _searchError = tr("至少输入三个字符。"));
      return;
    }
    setState(() { _searching = true; _searchError = null; });
    try {
      final result = await widget.harness.mcpControl(action: 'search', query: term);
      final rows = [
        for (final raw in (result['results'] as List? ?? const []))
          if (raw is Map) Map<String, dynamic>.from(raw),
      ];
      if (mounted) setState(() => _results = rows);
    } catch (error) {
      final text = error.toString();
      if (mounted) {
        setState(() => _searchError = text.contains('REGISTRY_QUERY_TOO_SHORT')
            ? tr("至少输入三个字符。")
            : tr("连不上官方注册表，可以改用手动填写。"));
      }
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  /// Selecting an entry fills the form for review. Source tag like the list, shorter.
  Widget _kindBadge(String kind) {
    final colors = PupuColors.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
      decoration: BoxDecoration(
        color: colors.panel,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: colors.border),
      ),
      child: Text(
        kind == 'skill' ? 'Skill' : 'MCP',
        style: PupuType.caption(context).copyWith(color: colors.disabled),
      ),
    );
  }

  /// MCP has a description; the Skill search API does not, so show source and installs instead.
  String _resultSubtitle(Map<String, dynamic> entry) {
    final description = entry['description']?.toString() ?? '';
    if (description.isNotEmpty) return description;
    final repo = entry['repo']?.toString() ?? '';
    final installs = entry['installs'];
    if (installs is int) return '$repo · $installs';
    return repo;
  }

  void _pick(Map<String, dynamic> entry) {
    // Skill install is not available yet: search works, install does not — say so.
    if (entry['kind'] == 'skill') {
      setState(() => _searchError = tr("Skill 暂时还不能在这里安装，先记下名字。"));
      return;
    }
    final source = entry['source'];
    if (source is! Map) {
      setState(() => _searchError = tr("这条没有可用的连接方式。"));
      return;
    }
    final map = Map<String, dynamic>.from(source);
    setState(() {
      _results = const [];
      _id.text = entry['suggestedId']?.toString() ?? '';
      _title.text = entry['title']?.toString() ?? '';
      if (map['type'] == 'remote') {
        _remote = true;
        _url.text = map['url']?.toString() ?? '';
      } else {
        _remote = false;
        _command.text = map['command']?.toString() ?? 'npx';
        _args.text = (map['args'] as List? ?? const []).map((a) => a.toString()).join(' ');
      }
      _error = null;
    });
  }

  Future<void> _submit() async {
    final id = _id.text.trim().toLowerCase();
    if (!RegExp(r'^[a-z0-9][a-z0-9-]{0,31}$').hasMatch(id)) {
      setState(() => _error = tr("标识只能用字母、数字和连字符，最多 32 位。"));
      return;
    }
    final source = _remote
        ? {'type': 'remote', 'url': _url.text.trim()}
        : {
            'type': 'stdio',
            'command': _command.text.trim(),
            'args': _args.text.trim().isEmpty
                ? <String>[]
                : _args.text.trim().split(RegExp(r'\s+')),
          };
    setState(() { _busy = true; _error = null; });
    try {
      await widget.harness.mcpControl(
        action: 'add',
        id: id,
        title: _title.text.trim().isEmpty ? id : _title.text.trim(),
        source: source,
      );
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      final text = error.toString();
      if (mounted) {
        setState(() {
          _error = text.contains('MCP_DUPLICATE_ID')
              ? tr("这个标识已经用过了，换一个。")
              : text.contains('MCP_BAD_URL')
              ? tr("地址需要是 https，或本机的 http://127.0.0.1。")
              : tr("添加没有完成，请核对后重试。");
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(tr("添加外部能力")),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _search,
                      decoration: InputDecoration(
                        labelText: tr("搜索官方市场"),
                        hintText: 'github, filesystem…',
                      ),
                      onSubmitted: (_) => _runSearch(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  TextButton(
                    onPressed: _searching ? null : _runSearch,
                    child: Text(_searching ? tr("搜索中…") : tr("搜索")),
                  ),
                ],
              ),
              if (_searchError != null) ...[
                const SizedBox(height: 8),
                PupuHint(_searchError!, tone: PupuTone.error),
              ],
              if (_results.isNotEmpty) ...[
                const SizedBox(height: 8),
                Container(
                  constraints: const BoxConstraints(maxHeight: 180),
                  decoration: BoxDecoration(
                    border: Border.all(color: PupuColors.of(context).border),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: _results.length,
                    itemBuilder: (context, index) {
                      final entry = _results[index];
                      return InkWell(
                        onTap: () => _pick(entry),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Flexible(
                                    child: Text(
                                      entry['title']?.toString() ?? '',
                                      style: PupuType.label(context),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                  const SizedBox(width: 6),
                                  _kindBadge(entry['kind']?.toString() ?? 'mcp'),
                                ],
                              ),
                              Text(
                                _resultSubtitle(entry),
                                style: PupuType.caption(context),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
                const SizedBox(height: 12),
              ],
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(value: true, label: Text(tr("远程地址"))),
                  ButtonSegment(value: false, label: Text(tr("本地命令"))),
                ],
                selected: {_remote},
                onSelectionChanged: (value) => setState(() => _remote = value.first),
              ),
              const SizedBox(height: 12),
              TextField(controller: _id, decoration: InputDecoration(labelText: tr("标识"), hintText: 'github')),
              const SizedBox(height: 8),
              TextField(controller: _title, decoration: InputDecoration(labelText: tr("显示名称"), hintText: 'GitHub')),
              const SizedBox(height: 8),
              if (_remote)
                TextField(
                  controller: _url,
                  decoration: const InputDecoration(labelText: 'URL', hintText: 'https://example.com/mcp'),
                )
              else ...[
                TextField(
                  controller: _command,
                  decoration: InputDecoration(labelText: tr("命令"), hintText: 'npx'),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _args,
                  decoration: InputDecoration(
                    labelText: tr("参数"),
                    hintText: '-y @modelcontextprotocol/server-filesystem /path',
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  tr("这条命令会以你的权限在这台 Mac 上运行。确认前请看清每一个参数。"),
                  style: PupuType.caption(context).copyWith(color: PupuColors.of(context).error),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 10),
                PupuHint(_error!, tone: PupuTone.error),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context, false), child: Text(tr("取消"))),
        TextButton(onPressed: _busy ? null : _submit, child: Text(_busy ? tr("添加中…") : tr("添加"))),
      ],
    );
  }
}
