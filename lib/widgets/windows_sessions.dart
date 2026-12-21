import 'dart:async';

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../l10n/pupu_localizations.dart';

typedef SessionTarget = ({String id, String? message});

class WindowsSessions extends StatefulWidget {
  const WindowsSessions({
    super.key,
    required this.harness,
    required this.active,
    required this.version,
    required this.onOpen,
    this.onNew,
    this.dialog = false,
  });
  final CompanionHarness harness;
  final String? active;
  final int version;
  final ValueChanged<SessionTarget> onOpen;
  final VoidCallback? onNew;
  final bool dialog;
  @override
  State<WindowsSessions> createState() => _WindowsSessionsState();
}

class _WindowsSessionsState extends State<WindowsSessions> {
  final search = TextEditingController();
  Timer? debounce;
  int epoch = 0, serial = 0;
  List<CompanionSession> sessions = [];
  CompanionSearchResult result = CompanionSearchResult.empty;
  bool searching = false, failed = false, scanFailed = false;
  String get query => search.text.trim();
  @override
  void initState() {
    super.initState();
    refresh();
  }

  @override
  void didUpdateWidget(WindowsSessions old) {
    super.didUpdateWidget(old);
    if (old.version != widget.version || old.active != widget.active) refresh();
  }

  Future<void> refresh() async {
    final ticket = ++serial;
    try {
      final page = await widget.harness.listSessions();
      if (!mounted || ticket != serial) return;
      setState(() {
        sessions = page.sessions.where((s) => s.kind != 'task').toList();
        failed = false;
      });
    } catch (_) {
      if (mounted && ticket == serial) setState(() => failed = true);
    }
  }

  void filter() {
    debounce?.cancel();
    final ticket = ++epoch;
    final q = query;
    setState(() {
      result = CompanionSearchResult.empty;
      searching = q.isNotEmpty;
      scanFailed = false;
    });
    if (q.isEmpty) return;
    debounce = Timer(const Duration(milliseconds: 200), () async {
      try {
        final hits = await widget.harness.searchSessions(q);
        if (mounted && ticket == epoch) {
          setState(() {
            result = hits;
            searching = false;
          });
        }
      } catch (_) {
        if (mounted && ticket == epoch) {
          setState(() {
            scanFailed = true;
            searching = false;
          });
        }
      }
    });
  }

  @override
  void dispose() {
    debounce?.cancel();
    search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final titles = sessions
        .where(
          (s) =>
              query.isEmpty ||
              s.title.toLowerCase().contains(query.toLowerCase()),
        )
        .toList();
    final hits = result.hits
        .where((h) => h.kind != 'task' && h.messageId != null)
        .toList();
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 16, 12, 10),
      child: Column(
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  tr('一起聊过的'),
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              if (widget.dialog)
                IconButton(
                  tooltip: tr('关闭'),
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close),
                )
              else
                IconButton(
                  tooltip: tr('新对话'),
                  onPressed: widget.onNew,
                  icon: const Icon(Icons.add_comment_outlined),
                ),
            ],
          ),
          const SizedBox(height: 8),
          TextField(
            controller: search,
            autofocus: widget.dialog,
            onChanged: (_) => filter(),
            decoration: InputDecoration(
              isDense: true,
              filled: true,
              fillColor: colors.surface,
              prefixIcon: const Icon(Icons.search, size: 18),
              hintText: tr('搜索会话'),
              suffixIcon: search.text.isEmpty
                  ? null
                  : IconButton(
                      icon: const Icon(Icons.close, size: 16),
                      onPressed: () {
                        search.clear();
                        filter();
                      },
                    ),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(12),
                borderSide: BorderSide.none,
              ),
            ),
          ),
          const SizedBox(height: 10),
          if (searching) const LinearProgressIndicator(),
          if (failed || scanFailed)
            TextButton(
              onPressed: () {
                refresh();
                filter();
              },
              child: Text(tr('重试')),
            ),
          Expanded(
            child: ListView(
              children: [
                for (final s in titles)
                  ListTile(
                    dense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                    selectedTileColor: colors.primary.withValues(alpha: .09),
                    selected: s.id == widget.active,
                    title: Text(
                      s.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: s.sourceLabel.isEmpty
                        ? null
                        : Text(
                            s.sourceLabel,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                    trailing: s.unread > 0
                        ? Badge.count(count: s.unread)
                        : null,
                    onTap: () => widget.onOpen((id: s.id, message: null)),
                  ),
                if (hits.isNotEmpty && titles.isNotEmpty) const Divider(),
                for (final h in hits)
                  ListTile(
                    dense: true,
                    title: Text(
                      h.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text(
                      h.snippet ?? '',
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                    ),
                    onTap: () =>
                        widget.onOpen((id: h.sessionId, message: h.messageId)),
                  ),
                if (result.partial)
                  Text(tr('更早的内容还没搜完'))
                else if (query.isNotEmpty &&
                    !searching &&
                    !scanFailed &&
                    titles.isEmpty &&
                    hits.isEmpty)
                  Text(tr('没有匹配的会话')),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
