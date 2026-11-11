import '../l10n/pupu_localizations.dart';

import 'dart:async';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';

/// A data page: viewing or changing memory never starts/cancels a model turn.
class MemoryPage extends StatefulWidget {
  const MemoryPage({super.key, required this.harness});
  final CompanionHarness harness;
  @override
  State<MemoryPage> createState() => _MemoryPageState();
}

class _MemoryPageState extends State<MemoryPage> {
  final _query = TextEditingController();
  List<Map<String, dynamic>> _items = [];
  String? _error;
  bool _loading = true, _mutating = false, _loaded = false;
  int _generation = 0;
  Timer? _debounce;
  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _loading = !_loaded;
      _error = null;
    });
    try {
      final items = await widget.harness.listMemories(
        query: _query.text.trim(),
      );
      if (!mounted || generation != _generation) return;
      setState(() {
        _items = items;
        _loaded = true;
        _loading = false;
      });
    } catch (_) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _loading = false;
        _error = tr("记忆暂时没读到，请重试。");
      });
    }
  }

  Future<void> _change(
    Map<String, dynamic> item,
    String action, {
    String? text,
    String? scope,
    bool? pinned,
  }) async {
    if (_mutating) return;
    setState(() {
      _mutating = true;
      _error = null;
    });
    try {
      await widget.harness.editMemory(
        item['id'] as String,
        item['revision'] as int,
        action,
        text: text,
        scope: scope,
        pinned: pinned,
      );
      if (mounted) await _load();
    } catch (error) {
      if (mounted) setState(() => _error = tr("没能保存：{0}", [error]));
    } finally {
      if (mounted) setState(() => _mutating = false);
    }
  }

  Future<void> _edit(Map<String, dynamic> item) async {
    final text = TextEditingController(text: item['text'] as String);
    final scope = TextEditingController(
      text: item['scope'] == 'global' ? '' : item['scope'] as String,
    );
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("修改记忆")),
        content: SizedBox(
          width: 360,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: text,
                minLines: 2,
                maxLines: 5,
                maxLength: 500,
                decoration: InputDecoration(labelText: tr("记住的内容")),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: scope,
                maxLength: 120,
                decoration: InputDecoration(
                  labelText: tr("适用项目"),
                  hintText: tr("留空表示全局"),
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(tr("取消")),
          ),
          ValueListenableBuilder<TextEditingValue>(
            valueListenable: text,
            builder: (context, value, _) => TextButton(
              onPressed: value.text.trim().isEmpty
                  ? null
                  : () => Navigator.pop(context, true),
              child: Text(tr("保存")),
            ),
          ),
        ],
      ),
    );
    final value = text.text.trim(), project = scope.text.trim();
    // Dialog transitions can outlive the awaiting future; dispose after their animation.
    Future<void>.delayed(const Duration(milliseconds: 300), () {
      text.dispose();
      scope.dispose();
    });
    if (saved == true && mounted && value.isNotEmpty) {
      await _change(
        item,
        'update',
        text: value,
        scope: project.isEmpty ? 'global' : project,
      );
    }
  }

  Future<void> _forget(Map<String, dynamic> item) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("忘记这条记忆？")),
        content: Text(tr("会删除这条记忆、旧版本和检索索引。历史聊天仍保留；不会自动从旧聊天重新记住。")),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(tr("取消")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(tr("忘记")),
          ),
        ],
      ),
    );
    if (yes == true && mounted) await _change(item, 'forget');
  }

  Future<void> _source(Map<String, dynamic> item) async {
    try {
      final source = await widget.harness.memorySource(item['id'] as String);
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(tr("记忆来源")),
          content: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: SelectionArea(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      source['available'] == true
                          ? source['text'] as String
                          : tr(source['reason'] as String? ?? '来源不可用'),
                    ),
                    if ((source['versions'] as List? ?? []).length > 1) ...[
                      const SizedBox(height: 12),
                      ExpansionTile(
                        title: Text(tr("修改记录")),
                        tilePadding: EdgeInsets.zero,
                        children: [
                          for (final version in source['versions'] as List)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Text(
                                '${version['supersededBy'] == null ? tr("当前") : tr("已替代")}：${version['text']}',
                                style: PupuType.hint(context),
                              ),
                            ),
                        ],
                      ),
                    ],
                    if (source['sessionId'] != null) ...[
                      const SizedBox(height: 12),
                      Text(tr("来自历史对话的原始消息"), style: PupuType.caption(context)),
                    ],
                  ],
                ),
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(tr("关闭")),
            ),
          ],
        ),
      );
    } catch (_) {
      if (mounted) setState(() => _error = tr("来源没能读到，请重试。"));
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    key: const ValueKey('memory-page'),
    children: [
      Text(tr("我记住的事"), style: PupuType.title(context)),
      const SizedBox(height: 8),
      Text(tr("只保存你明确让我记住的内容。称呼和回答语言默认常驻，可自行取消。"), style: PupuType.hint(context)),
      const SizedBox(height: 6),
      Text(
        tr("常驻最多 4 条，并有内容长度限制；在适用范围内每轮都会提供给 Pupu。普通记忆按需查找。"),
        style: PupuType.hint(context),
      ),
      const SizedBox(height: 14),
      TextField(
        controller: _query,
        decoration: InputDecoration(hintText: tr("查找记忆或项目")),
        onChanged: (_) {
          _debounce?.cancel();
          _debounce = Timer(const Duration(milliseconds: 250), _load);
        },
      ),
      const SizedBox(height: 12),
      if (_loading) const LinearProgressIndicator(),
      if (_error != null) ...[
        Text(_error!, style: PupuType.hint(context).copyWith(color: PupuColors.of(context).error)),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(onPressed: _load, child: Text(tr("重试"))),
        ),
      ],
      if (!_loading && _error == null && _items.isEmpty)
        Padding(
          padding: EdgeInsets.symmetric(vertical: 16),
          child: Text(tr("没有找到记忆。你可以说「记住……」。"), style: PupuType.hint(context)),
        ),
      for (final item in _items)
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: PupuColors.of(context).panel,
              border: Border.all(color: PupuColors.of(context).border),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SelectableText(item['text'] as String, style: PupuType.body(context)),
                  const SizedBox(height: 6),
                  Text(
                    '${item['scope'] == 'global' ? tr("全局") : item['scope']}${item['kind'] == 'profile' ? tr(" · 基础偏好") : ''} · ${item['source'] == null ? tr("旧版记忆，来源未知") : tr("有来源")}${item['pinned'] == true ? tr(" · 已常驻") : ''}${item['createdAt'] is String ? ' · ${DateTime.tryParse(item['createdAt'] as String)?.toLocal().toString().split(' ').first ?? tr("时间未知")}' : ''}',
                    style: PupuType.caption(context),
                  ),
                  Wrap(
                    spacing: 4,
                    children: [
                      TextButton(
                        onPressed: _mutating ? null : () => _source(item),
                        child: Text(tr("来源")),
                      ),
                      TextButton(
                        onPressed: _mutating ? null : () => _edit(item),
                        child: Text(tr("修改")),
                      ),
                      TextButton(
                        onPressed: _mutating
                            ? null
                            : () => _change(
                                item,
                                'pin',
                                pinned: item['pinned'] != true,
                              ),
                        child: Text(
                          item['pinned'] == true ? tr("取消常驻") : tr("设为常驻"),
                        ),
                      ),
                      TextButton(
                        onPressed: _mutating ? null : () => _forget(item),
                        child: Text(tr("忘记")),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
    ],
  );
}
