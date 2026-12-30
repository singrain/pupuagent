import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';

import 'companion_image.dart';
import 'windows_sessions.dart';

import 'package:flutter/material.dart';

import '../agent/windows_live.dart';

import '../agent/companion_harness.dart';
import '../agent/desktop_host.dart';
import '../agent/pi_harness.dart';
import '../l10n/pupu_localizations.dart';
import 'message_markdown.dart';
import '../agent/windows_shell.dart';
import 'model_setup_dialog.dart';
import 'model_section.dart';
import 'windows_panels.dart';
import 'remote_settings.dart';

class WindowsChat extends StatefulWidget {
  const WindowsChat({super.key, this.harness});
  final CompanionHarness? harness;

  @override
  State<WindowsChat> createState() => _WindowsChatState();
}

class _WindowsChatState extends State<WindowsChat> with WidgetsBindingObserver {
  final _pendingNotices = <String, CompanionNotice>{};

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    WindowsShell.trayLabels(
      tr('打开聊天'),
      tr('桌面宠物'),
      tr('退出 pupu'),
    ).catchError((_) {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _showNotices();
  }

  void _showNotices() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _pendingNotices.isEmpty) return;
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) {
        return;
      }
      final notices = _pendingNotices.values.toList();
      _pendingNotices.clear();
      for (final notice in notices) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              [
                notice.title,
                notice.text,
              ].where((part) => part.isNotEmpty).join('\n'),
            ),
            duration: const Duration(seconds: 10),
          ),
        );
        unawaited(harness.acknowledgeNotice(notice.id));
        if (notice.sessionId == active) reload();
      }
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  Future<void> _notice(CompanionNotice notice) async {
    if (!mounted || _pendingNotices.containsKey(notice.id)) return;
    _pendingNotices[notice.id] = notice;
    if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) {
      _showNotices();
      return;
    }
    try {
      await WindowsShell.notifyInTray(tr('有新提醒，点击查看。'));
    } on PlatformException {
      // Retain the in-app reminder if Explorer is restarting.
    } on MissingPluginException {
      // Test and older runners can still show the message in chat.
    }
  }

  late final CompanionHarness harness =
      widget.harness ?? PiHarness(host: DesktopHost.windows);
  final input = TextEditingController();
  final focus = FocusNode();
  final scroll = ScrollController();
  final messages = <CompanionMessage>[];
  bool loading = true, busy = false, failed = false;
  String? active;
  final drafts = <String?, String>{};
  bool dirty = false;
  int turn = 0;
  int serial = 0;
  final queue = <String, String>{};
  final inserting = <String>{};
  CompanionRun? run;
  bool stopping = false, canQueue = false;
  ModalRoute<dynamic>? approval;

  void dismissApproval() {
    final route = approval;
    approval = null;
    if (route != null && route.isActive) route.navigator?.removeRoute(route);
  }

  void stop() {
    if (!busy || stopping) return;
    setState(() {
      stopping = true;
      turn++;
    });
    harness.cancel();
    dismissApproval();
  }

  Future<T?> confirm<T>({
    required BuildContext context,
    required WidgetBuilder builder,
  }) async {
    final generation = turn;
    try {
      return await showDialog<T>(
        context: context,
        builder: (ctx) {
          approval = ModalRoute.of(ctx);
          if (generation != turn || !busy) {
            final route = approval;
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (route != null && route.isActive) {
                route.navigator?.removeRoute(route);
              }
            });
            return const SizedBox.shrink();
          }
          return builder(ctx);
        },
      );
    } finally {
      if (generation == turn) approval = null;
    }
  }

  Future<void> insert(String id) async {
    final target = run;
    final text = queue[id];
    if (text == null || inserting.contains(id) || stopping) return;
    if (target == null || target.sessionId == null) {
      notify(tr('当前任务暂时不能插入消息，这条仍在排队。'));
      return;
    }
    setState(() => inserting.add(id));
    final result = await harness.steer(
      guidanceId: id,
      text: text,
      sessionId: target.sessionId!,
      targetRunId: target.requestId,
      runEpoch: target.epoch,
    );
    if (!mounted || result.accepted || !inserting.remove(id)) return;
    setState(() {});
    notify(tr('当前任务暂时不能插入消息，这条仍在排队。'));
  }

  void restoreQueue() {
    if (queue.isEmpty) return;
    if (harness.configuringModel) {
      // Keep normal messages out of the API key field and never auto-send after setup.
      canQueue = false;
      return;
    }
    input.text = [
      ...queue.values,
      if (input.text.isNotEmpty) input.text,
    ].join('\n');
    queue.clear();
    inserting.clear();
  }

  Widget queuedRow(String id, String text) => Row(
    children: [
      Expanded(child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis)),
      if (!inserting.contains(id)) ...[
        TextButton(
          onPressed: stopping ? null : () => insert(id),
          child: Text(tr('插入')),
        ),
        TextButton(
          onPressed: () => setState(() {
            queue.remove(id);
            input.text = [
              text,
              if (input.text.isNotEmpty) input.text,
            ].join('\n');
            focus.requestFocus();
          }),
          child: Text(tr('修改')),
        ),
        IconButton(
          tooltip: tr('删除'),
          onPressed: () => setState(() => queue.remove(id)),
          icon: const Icon(Icons.close, size: 16),
        ),
      ] else
        Text(tr('已排队')),
    ],
  );
  WindowsLive? live;
  Uint8List? frame;
  bool speaking = false;
  bool readLiveReplies = false;
  bool picking = false;
  final files = <CompanionAttachmentDraft>[];
  final fileDrafts = <String?, List<CompanionAttachmentDraft>>{};
  List<CompanionAttachmentDraft> sending = [];
  int sessionVersion = 0, older = 0;
  bool preparing = false, paging = false;
  String? match;
  String partial = '';

  @override
  void initState() {
    super.initState();
    harness.onWindowsAction = approve;
    harness.onDream = (_) => reload();
    harness.onTransportLost = () {
      stopping = true;
      turn++;
      dismissApproval();
    };
    harness.onRun = (event) {
      run = event.phase == 'start' ? event : null;
    };
    harness.onGuidance = (event) {
      if (!mounted ||
          event.phase == 'queued' ||
          !inserting.remove(event.guidanceId)) {
        return;
      }
      setState(() {
        if (event.phase == 'adopted') {
          queue.remove(event.guidanceId);
          messages.add(CompanionMessage('user', event.text));
        } else {
          stopping = true;
        }
      });
    };
    CompanionImageLoader.register(
      (session, id, index) => harness.messageImage(session, id, index: index),
    );
    WindowsShell.onDrop(
      (paths) => attach(() => harness.droppedAttachments(paths)),
    );
    harness.onAttachmentResult = (results) {
      for (final row in results) {
        for (final draft in sending) {
          if (draft.id != row['id'] || row['status'] == 'prepared') continue;
          draft.status = row['delivered'] == true ? 'sent' : 'failed';
          draft.reason = row['reason'] as String?;
        }
      }
    };
    harness.onPartial = (delta) {
      if (mounted && busy && !harness.sensitiveInput) {
        setState(() => partial += delta);
      }
    };
    harness.onChannelSessions = reload;
    harness.onCollaboration = (turn) {
      if (turn.sessionId == active &&
          (turn.phase == 'done' || turn.phase == 'failed')) {
        reload();
      }
    };
    WidgetsBinding.instance.addObserver(this);
    harness.onNotice = _notice;
    restore();
  }

  void notify(String value) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(value)));
  }

  Future<void> attach(
    Future<List<CompanionAttachmentDraft>> Function() read, {
    bool paste = false,
  }) async {
    if (!mounted ||
        preparing ||
        busy ||
        loading ||
        failed ||
        harness.sensitiveInput ||
        frame != null ||
        live != null ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    final session = active;
    final before = input.value;
    setState(() => preparing = true);
    try {
      final added = await read();
      if (!mounted || session != active || harness.sensitiveInput) return;
      if (paste && added.isEmpty) {
        final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
        if (!mounted ||
            text == null ||
            input.value != before ||
            session != active ||
            harness.sensitiveInput) {
          return;
        }
        final selection = before.selection;
        final start = selection.isValid ? selection.start : before.text.length;
        final end = selection.isValid ? selection.end : start;
        input.value = TextEditingValue(
          text: before.text.replaceRange(start, end, text),
          selection: TextSelection.collapsed(offset: start + text.length),
        );
        return;
      }
      final size = [...files, ...added].fold<int>(0, (sum, d) {
        final s = d.bytesBase64;
        return sum +
            s.length ~/ 4 * 3 -
            (s.endsWith('==')
                ? 2
                : s.endsWith('=')
                ? 1
                : 0);
      });
      if (files.length + added.length > 5 || size > 20 * 1024 * 1024) {
        notify(tr('一次最多 5 个文件，单个 10 MB，合计 20 MB。'));
        return;
      }
      files.addAll(added);
    } catch (e) {
      notify(e is FormatException ? e.message : tr('读取失败或内容大小异常'));
    } finally {
      if (mounted) {
        setState(() => preparing = false);
        focus.requestFocus();
      }
    }
  }

  Future<void> earlier() async {
    final id = active;
    if (id == null || paging || older <= 0 || busy || loading) return;
    setState(() => paging = true);
    try {
      final page = await harness.openEarlierWindow(id, older);
      if (!mounted || active != id) return;
      messages.insertAll(
        0,
        page.messages.where((m) => m.role == 'user' || m.role == 'assistant'),
      );
      older = page.messages.isEmpty ? 0 : older - page.messages.length;
    } catch (_) {
      notify(tr('更早的消息暂时没读到，请重试。'));
    } finally {
      if (mounted) setState(() => paging = false);
    }
  }

  Future<void> showSessions() async {
    if (busy ||
        loading ||
        preparing ||
        harness.sensitiveInput ||
        frame != null ||
        live != null) {
      return;
    }
    final target = await showDialog<SessionTarget>(
      context: context,
      builder: (ctx) => Dialog(
        child: SizedBox(
          width: 460,
          height: 560,
          child: WindowsSessions(
            harness: harness,
            active: active,
            version: sessionVersion,
            dialog: true,
            onOpen: (target) => Navigator.pop(ctx, target),
          ),
        ),
      ),
    );
    if (target != null && mounted) {
      await switchSession(target.id, messageId: target.message);
    }
  }

  Future<Object?> approve(String operation, [Map? detail]) async {
    if (!busy || stopping || picking || harness.sensitiveInput || !mounted) {
      return null;
    }
    final current = turn;
    final watch = Stopwatch()..start();
    bool valid() =>
        mounted && busy && current == turn && watch.elapsed.inMinutes < 4;
    final title = switch (operation) {
      'extension' => detail?['title'] as String?,
      'codexBinary' => tr('选择已安装的 codex.exe'),
      'codexProject' => tr('选择交给 Codex 的项目文件夹'),
      'codexTask' =>
        detail?['edit'] == true ? tr('允许 Codex 修改项目？') : tr('请 Codex 只读检查项目？'),
      'createFolder' => tr('创建文件夹？'),
      'workspace' => tr('本轮允许读取所选文件夹？'),
      'saveText' => detail?['previous'] == null ? tr('新建文本文件？') : tr('替换文件内容？'),
      'list' => tr('列出所选文件夹的前 100 项'),
      'lines' => tr('统计所选文件的换行符'),
      'sha256' => tr('计算所选文件的 SHA-256'),
      'readControls' => tr('预览窗口中的文字和按钮'),
      'pressButton' => tr('选择要操作的窗口'),
      'minimize' => tr('最小化所选窗口'),
      'maximize' => tr('最大化所选窗口'),
      'restore' => tr('还原所选窗口'),
      _ => null,
    };
    if (title == null) return null;
    picking = true;
    try {
      if (operation == 'extension' ||
          operation == 'createFolder' ||
          operation.startsWith('codex')) {
        final extension = operation == 'extension';
        final chooseBinary = operation == 'codexBinary';
        final chooseProject = operation == 'codexProject';
        final review = operation == 'createFolder'
            ? (detail?['path'])
            : extension
            ? (detail?['detail'])
            : chooseBinary
            ? tr('未找到 Codex CLI。请只选择你信任的 codex.exe。')
            : [
                detail?['binary'],
                if (!chooseProject) detail?['cwd'],
                detail?['message'],
                if (detail?['background'] == true) tr('将在后台运行，可在任务中查看或停止。'),
                if (!chooseProject)
                  tr('任务将交给本机已登录的 Codex，结果会返回当前聊天并发送给 Pupu 的模型。'),
              ].join('\n\n');
        if (review is! String || review.isEmpty) return false;
        final decision = await confirm<Object>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            scrollable: true,
            content: SizedBox(width: 520, child: SelectableText(review)),
            actions: [
              TextButton(onPressed: stop, child: Text(tr('停止'))),
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(tr('拒绝')),
              ),
              if (extension && detail?['canTrust'] == true)
                TextButton(
                  onPressed: () => Navigator.pop(ctx, 'always'),
                  child: Text(tr('始终允许此扩展')),
                ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(
                  chooseBinary || chooseProject ? tr('选择') : tr('确认这次操作'),
                ),
              ),
            ],
          ),
        );
        if (!valid()) return null;
        if (extension) return decision;
        if (decision != true) return null;
        if (!chooseProject && !chooseBinary) return true;
        final selected = await (chooseProject
            ? WindowsShell.pickSpace()
            : WindowsShell.pickFile());
        return valid() ? selected : null;
      }
      if (operation == 'saveText') {
        final path = detail?['path'];
        final content = detail?['content'];
        final previous = detail?['previous'];
        if (path is! String ||
            content is! String ||
            previous != null && previous is! String) {
          return false;
        }
        final approved = await confirm<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            scrollable: true,
            content: SizedBox(
              width: 560,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SelectableText(path, textDirection: TextDirection.ltr),
                  if (previous is String) ...[
                    const Divider(),
                    Text(tr('原内容'), style: Theme.of(ctx).textTheme.titleSmall),
                    SelectableText(previous),
                  ],
                  const Divider(),
                  Text(tr('将写入的内容'), style: Theme.of(ctx).textTheme.titleSmall),
                  SelectableText(content.isEmpty ? tr('（空文件）') : content),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: stop, child: Text(tr('停止'))),
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(tr('拒绝')),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(tr('确认这次操作')),
              ),
            ],
          ),
        );
        return valid() && approved == true;
      }
      if (['workspace', 'list', 'lines', 'sha256'].contains(operation)) {
        final allowed = await confirm<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            content: Text(
              operation == 'workspace'
                  ? tr('本轮回复结束前，Pupu 可读取所选文件夹及子目录中的文本并发送给模型。每次写入都会另行确认。')
                  : tr('仅将本次结果交给模型，不授权其他文件操作。'),
            ),
            actions: [
              TextButton(onPressed: stop, child: Text(tr('停止'))),
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(tr('拒绝')),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(tr('确认这次操作')),
              ),
            ],
          ),
        );
        if (allowed != true || !valid()) return null;
        final selected = await (operation == 'list' || operation == 'workspace'
            ? WindowsShell.pickSpace()
            : WindowsShell.pickFile());
        return valid() ? selected : null;
      }
      final windows = await WindowsShell.windows();
      if (!mounted || !valid() || windows == null) return null;
      final index = await confirm<int>(
        context: context,
        builder: (ctx) => SimpleDialog(
          title: Text(title),
          children: [
            SimpleDialogOption(onPressed: stop, child: Text(tr('停止'))),
            for (int i = 0; i < windows.length; i++)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, i),
                child: Text(
                  windows[i],
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            SimpleDialogOption(
              onPressed: () => Navigator.pop(ctx),
              child: Text(tr('拒绝')),
            ),
          ],
        ),
      );
      if (index == null || !valid()) return null;
      if (operation == 'readControls' || operation == 'pressButton') {
        final rows = await WindowsShell.controls(index, operation);
        // A name alone cannot distinguish two equally labelled buttons.
        if (operation == 'pressButton') {
          final seen = <String>{};
          final duplicates = <String>{};
          for (final row in rows) {
            if (!seen.add(row['name']!)) duplicates.add(row['name']!);
          }
          rows.removeWhere((row) => duplicates.contains(row['name']));
        }
        if (!mounted || !valid()) return null;
        if (rows.isEmpty) {
          notify(tr('没有找到可用的控件'));
          return null;
        }
        if (operation == 'readControls') {
          final labels = rows.map((row) => row['name']!).toList();
          final approved = await confirm<bool>(
            context: context,
            builder: (ctx) => AlertDialog(
              title: Text(tr('将以下内容发送给模型？')),
              scrollable: true,
              content: SizedBox(
                width: 520,
                child: SelectableText(labels.join('\n')),
              ),
              actions: [
                TextButton(onPressed: stop, child: Text(tr('停止'))),
                TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: Text(tr('拒绝')),
                ),
                FilledButton(
                  onPressed: () => Navigator.pop(ctx, true),
                  child: Text(tr('确认这次操作')),
                ),
              ],
            ),
          );
          return valid() && approved == true ? labels : null;
        }
        final selected = await confirm<Map<String, String>>(
          context: context,
          builder: (ctx) => SimpleDialog(
            title: Text(tr('选择按钮')),
            children: [
              SimpleDialogOption(onPressed: stop, child: Text(tr('停止'))),
              for (final row in rows)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(ctx, row),
                  child: Text(row['name']!),
                ),
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx),
                child: Text(tr('拒绝')),
              ),
            ],
          ),
        );
        if (!mounted || !valid() || selected == null) return null;
        final approved = await confirm<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(tr('确认点击此按钮？')),
            content: Text([windows[index], selected['name']!].join('\n')),
            actions: [
              TextButton(onPressed: stop, child: Text(tr('停止'))),
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(tr('拒绝')),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(tr('确认这次操作')),
              ),
            ],
          ),
        );
        if (!valid() || approved != true) return null;
        return await WindowsShell.pressControl(index, selected);
      }
      return await WindowsShell.arrange(index, operation);
    } finally {
      picking = false;
    }
  }

  Future<void> capture() async {
    if (match != null) {
      await switchSession(active, refresh: true);
      if (!mounted || match != null) return;
    }
    if (live != null) {
      live!.close();
      return;
    }
    if (picking ||
        frame != null ||
        busy ||
        loading ||
        preparing ||
        files.isNotEmpty ||
        harness.sensitiveInput) {
      return;
    }
    picking = true;
    WindowsLive? session;
    final id = active;
    try {
      session = await WindowsLive.start();
      if (!mounted ||
          active != id ||
          busy ||
          harness.sensitiveInput ||
          files.isNotEmpty ||
          preparing) {
        return;
      }
      setState(() => live = session);
      picking = false;
      await WindowsShell.open(session.url);
      final image = await session.frame;
      if (mounted && active == id && !busy && !harness.sensitiveInput) {
        setState(() => frame = image);
      }
    } catch (_) {
      reportFailure();
    } finally {
      session?.close();
      if (live == null) picking = false;
      if (readLiveReplies && speaking) unawaited(speak(''));
      readLiveReplies = false;
      if (mounted) setState(() => live = null);
    }
  }

  Future<void> dictate() async {
    if (busy || harness.sensitiveInput) return;
    focus.requestFocus();
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || !focus.hasFocus || busy || harness.sensitiveInput) return;
    try {
      await WindowsShell.dictate();
    } catch (_) {
      reportFailure();
    }
  }

  Future<void> speak(String text) async {
    try {
      await WindowsShell.speak(text);
      if (mounted) setState(() => speaking = text.isNotEmpty);
    } catch (_) {
      reportFailure();
    }
  }

  Future<void> restore() async {
    try {
      await harness.initialize();
      if (!mounted) return;
      final id = (await harness.listSessions()).activeId;
      if (!mounted) return;
      active = id;
      if (id != null) {
        final page = await harness.openSessionWindow(id, limit: 100);
        older = page.total - page.messages.length;
        messages.addAll(
          page.messages.where((m) => m.role == 'user' || m.role == 'assistant'),
        );
      }
      if (messages.isEmpty || harness.sensitiveInput) {
        messages.add(CompanionMessage('assistant', harness.initialReply));
      }
    } catch (_) {
      failed = true;
    }
    if (!mounted) return;
    final recovered = harness.recoveredDraft;
    if (!harness.sensitiveInput && recovered != null && recovered.isNotEmpty) {
      input.text = [
        recovered,
        if (input.text.isNotEmpty) input.text,
      ].join('\n');
      harness.recoveredDraft = null;
      notify(tr('上次发送中断，文字已放回输入框，未自动重发。'));
    }
    setState(() => loading = false);
    focus.requestFocus();
  }

  void reload() {
    if (mounted) setState(() => sessionVersion++);
    if (!mounted || active == null || harness.sensitiveInput) return;
    if (loading || busy) {
      dirty = true;
      return;
    }
    switchSession(active, refresh: true);
  }

  void reportFailure() {
    if (mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(tr('连接未就绪'))));
    }
  }

  Future<void> switchSession(
    String? id, {
    bool refresh = false,
    String? messageId,
  }) async {
    if (paging || preparing) return;
    if (busy ||
        loading ||
        harness.sensitiveInput ||
        (!refresh && (frame != null || live != null))) {
      return;
    }
    setState(() => loading = true);
    try {
      id ??= (await harness.newSession())?.id;
      if (id == null) throw StateError('session');
      final page = messageId != null
          ? await harness.openSearchHit(id, messageId)
          : await harness.openSessionWindow(id, activate: !refresh, limit: 100);
      if (!mounted) return;
      if (scroll.hasClients &&
          (active != id || messageId != null || match != null)) {
        scroll.jumpTo(0);
      }
      if (active != id) {
        if (files.isNotEmpty) fileDrafts[active] = List.of(files);
        files
          ..clear()
          ..addAll(fileDrafts.remove(id) ?? []);
        drafts[active] = input.text;
        input.text = drafts.remove(id) ?? '';
      }
      active = id;
      final end = page.windowEnd ?? page.total;
      older = end - page.messages.length;
      match = messageId;
      if (messageId != null && !page.messages.any((m) => m.id == messageId)) {
        notify(tr('没有匹配的会话'));
      }
      messages
        ..clear()
        ..addAll(
          page.messages.where((m) => m.role == 'user' || m.role == 'assistant'),
        );
    } catch (_) {
      reportFailure();
    } finally {
      if (mounted) {
        setState(() => loading = false);
        if (dirty) {
          dirty = false;
          reload();
        }
      }
    }
  }

  Future<void> openPanel(WindowsPanel panel) async {
    final wasSecret = harness.sensitiveInput;
    void refreshModel() {
      if (!mounted) return;
      if (wasSecret && !harness.sensitiveInput) input.clear();
      if (!busy && queue.isNotEmpty) restoreQueue();
      setState(() {});
    }

    try {
      switch (panel) {
        case WindowsPanel.models:
          await showDialog<void>(
            context: context,
            builder: (ctx) => AlertDialog(
              title: Text(tr('管理模型')),
              content: SizedBox(
                width: 480,
                child: SingleChildScrollView(
                  child: ModelSection(harness: harness, windows: true),
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(ctx),
                  child: Text(tr('关闭')),
                ),
              ],
            ),
          );
          refreshModel();
        case WindowsPanel.model:
          if (await ModelSetupDialog.show(context, harness) == true) {
            refreshModel();
            notify(tr('模型已连接'));
          }
        case WindowsPanel.hub:
          final status = await harness.remoteControl('status');
          await WindowsShell.open('${status['localURL']}/hub');
        case WindowsPanel.remote:
          await showDialog<void>(
            context: context,
            builder: (_) => RemoteSettings.dialog(harness: harness),
          );
        case WindowsPanel.pet:
          await WindowsShell.togglePet();
        default:
          await showDialog<void>(
            context: context,
            builder: (_) => WindowsPanelDialog(panel: panel, harness: harness),
          );
      }
    } catch (_) {
      reportFailure();
    }
  }

  Future<void> send(String value, {bool queued = false}) async {
    if (loading || failed || preparing || paging) return;
    if (busy) {
      if (canQueue &&
          !stopping &&
          !harness.sensitiveInput &&
          value.trim().isNotEmpty) {
        setState(() => queue['win_${turn}_${++serial}'] = value.trim());
        input.clear();
        focus.requestFocus();
      }
      return;
    }
    if (match != null) {
      await switchSession(active, refresh: true);
      if (!mounted || match != null || busy) return;
    }
    final text =
        value.trim().isEmpty &&
            !harness.sensitiveInput &&
            (files.isNotEmpty || frame != null)
        ? tr('请帮我看看这些附件。')
        : value.trim();
    if (text.isEmpty) return;
    if (!harness.sensitiveInput && files.any((d) => d.bytesBase64.isEmpty)) {
      notify(
        files.firstWhere((d) => d.bytesBase64.isEmpty).reason ??
            tr('读取失败或内容大小异常'),
      );
      return;
    }
    final secret = harness.sensitiveInput;
    final sharing = live;
    final image = secret ? null : sharing?.preview.value ?? frame;
    if (sharing != null && image == null) {
      notify(tr('请先选择窗口并开启持续预览'));
      return;
    }
    if (sharing != null && speaking) unawaited(speak(''));
    sending = secret
        ? []
        : [
            ...files,
            if (image != null)
              CompanionAttachmentDraft(
                name: 'Pupu Live.jpg',
                mime: 'image/jpeg',
                bytesBase64: base64Encode(image),
              ),
          ];
    for (final d in sending) {
      d.status = 'sending';
      d.reason = null;
    }
    if (!secret) {
      files.clear();
      frame = null;
    }
    turn++;
    run = null;
    final heldQueue = queue.isNotEmpty && !queued;
    stopping = false;
    canQueue = !harness.configuringModel && sharing == null && image == null;
    if (!queued) input.clear();
    WindowsShell.petBusy(true);
    if (scroll.hasClients) scroll.jumpTo(0);
    setState(() {
      if (!secret) {
        final names = sending
            .where((d) => !d.mime.startsWith('image/'))
            .map((d) => d.name);
        final pictures = sending
            .where((d) => d.mime.startsWith('image/'))
            .toList();
        messages.add(
          CompanionMessage(
            'user',
            [...names, text].join('\n'),
            images: [
              for (int i = 0; i < pictures.length; i++)
                CompanionImageRef(
                  index: i,
                  bytes: base64Decode(pictures[i].bytesBase64),
                ),
            ],
          ),
        );
      }
      busy = true;
    });
    try {
      if (sending.isNotEmpty) harness.stageAttachments(sending);
      final reply = await harness.respond(text);
      if (!reply.completed) stopping = true;
      frame = null;
      if (!mounted) return;
      messages.add(CompanionMessage('assistant', reply.text));
      if (sharing != null &&
          sharing == live &&
          readLiveReplies &&
          reply.text.isNotEmpty) {
        unawaited(speak(reply.text));
      }
      if (active == null && !harness.sensitiveInput) {
        try {
          active = (await harness.listSessions()).activeId;
        } catch (_) {}
      }
    } catch (_) {
      stopping = true;
      messages.add(CompanionMessage('assistant', tr('连接未就绪')));
    } finally {
      dismissApproval();
      WindowsShell.petBusy(false);
      if (sending.isNotEmpty) {
        harness.stageAttachments([]);
        for (final d in sending.where((d) => d.status != 'sent')) {
          d.status = 'failed';
          d.reason ??= tr('没有确认送达');
          if (sharing == null) {
            files.add(d);
          } else if (mounted) {
            notify(d.reason!);
          }
        }
        sending = [];
      }
      sessionVersion++;
      if (mounted) {
        setState(() {
          partial = '';
          busy = false;
        });
        focus.requestFocus();
        if (queue.isNotEmpty) {
          if (stopping ||
              heldQueue ||
              inserting.isNotEmpty ||
              files.isNotEmpty ||
              harness.configuringModel) {
            restoreQueue();
          } else {
            final next = queue.remove(queue.keys.first)!;
            unawaited(send(next, queued: true));
          }
        }
        if (dirty) {
          dirty = false;
          reload();
        }
      }
    }
  }

  @override
  void dispose() {
    live?.close();
    if (speaking) WindowsShell.speak('').catchError((_) {});
    WidgetsBinding.instance.removeObserver(this);
    WindowsShell.onDrop(null);
    CompanionImageLoader.register(null);
    harness.onAttachmentResult = null;
    harness.onWindowsAction = null;
    harness.onRun = null;
    harness.onGuidance = null;
    harness.onTransportLost = null;
    harness.onDream = null;
    harness.onChannelSessions = null;
    harness.onCollaboration = null;
    harness.onNotice = null;
    harness.onPartial = null;
    harness.dispose();
    scroll.dispose();
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final secret = harness.sensitiveInput;
    final wide = MediaQuery.sizeOf(context).width >= 940 && !secret && !failed;
    final enabled =
        !busy &&
        !loading &&
        !preparing &&
        !paging &&
        live == null &&
        frame == null &&
        !secret;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyF, control: true):
            showSessions,
        const SingleActivator(LogicalKeyboardKey.keyN, control: true): () {
          if (enabled) switchSession(null);
        },
      },
      child: Scaffold(
        body: Row(
          children: [
            if (wide) ...[
              SizedBox(
                width: 242,
                child: Material(
                  color: colors.surfaceContainerLow,
                  child: IgnorePointer(
                    ignoring: !enabled,
                    child: WindowsSessions(
                      harness: harness,
                      active: active,
                      version: sessionVersion,
                      onNew: () => switchSession(null),
                      onOpen: (target) =>
                          switchSession(target.id, messageId: target.message),
                    ),
                  ),
                ),
              ),
              const VerticalDivider(width: 1),
            ],
            Expanded(
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 840),
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      children: [
                        Row(
                          children: [
                            Image.asset(
                              'assets/design/pupu-states/idle.png',
                              width: 44,
                              height: 44,
                            ),
                            const SizedBox(width: 12),
                            Text(
                              'Pupu',
                              style: Theme.of(context).textTheme.titleLarge,
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Text(
                                harness.label,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            if (!loading &&
                                !failed &&
                                !secret &&
                                !busy &&
                                frame == null &&
                                live == null) ...[
                              if (!wide)
                                IconButton(
                                  tooltip: tr('新对话'),
                                  icon: const Icon(Icons.add_comment_outlined),
                                  onPressed: () => switchSession(null),
                                ),
                              if (!wide)
                                IconButton(
                                  tooltip: tr('一起聊过的'),
                                  icon: const Icon(Icons.forum_outlined),
                                  onPressed: showSessions,
                                ),
                              PopupMenuButton<WindowsPanel>(
                                icon: const Icon(Icons.more_horiz),
                                onSelected: openPanel,
                                itemBuilder: (_) => [
                                  for (final panel in WindowsPanel.values)
                                    PopupMenuItem(
                                      value: panel,
                                      enabled:
                                          !(busy || loading) ||
                                          (panel != WindowsPanel.models &&
                                              panel != WindowsPanel.model),
                                      child: Row(
                                        children: [
                                          Icon(panel.icon, size: 18),
                                          const SizedBox(width: 12),
                                          Text(tr(panel.label)),
                                        ],
                                      ),
                                    ),
                                ],
                              ),
                            ],
                          ],
                        ),
                        const Divider(),
                        if (loading)
                          const Expanded(
                            child: Center(child: CircularProgressIndicator()),
                          )
                        else if (failed)
                          Expanded(
                            child: Center(
                              child: Text(
                                tr('我的连接模块暂时没启动起来。请重新打开 Pupu，我会再试一次。'),
                              ),
                            ),
                          )
                        else ...[
                          Expanded(
                            child: ListView.builder(
                              controller: scroll,
                              reverse: true,
                              itemCount:
                                  messages.length +
                                  (busy ? 1 : 0) +
                                  (older > 0 ? 1 : 0),
                              itemBuilder: (context, i) {
                                if (i == messages.length + (busy ? 1 : 0)) {
                                  return TextButton(
                                    onPressed: busy || paging ? null : earlier,
                                    child: Text(tr('加载更早的消息')),
                                  );
                                }
                                if (busy && i == 0) {
                                  return Padding(
                                    padding: const EdgeInsets.symmetric(
                                      vertical: 16,
                                    ),
                                    child: partial.isEmpty
                                        ? const LinearProgressIndicator()
                                        : SelectableText(partial),
                                  );
                                }
                                final m =
                                    messages[messages.length -
                                        1 -
                                        i +
                                        (busy ? 1 : 0)];
                                return Container(
                                  color: match != null && match == m.id
                                      ? colors.primaryContainer.withValues(
                                          alpha: .35,
                                        )
                                      : null,
                                  padding: const EdgeInsets.symmetric(
                                    vertical: 12,
                                  ),
                                  child: Column(
                                    crossAxisAlignment: m.role == 'user'
                                        ? CrossAxisAlignment.end
                                        : CrossAxisAlignment.start,
                                    children: [
                                      for (final ref in m.images)
                                        CompanionImage(
                                          key: ValueKey((
                                            active,
                                            m.id,
                                            ref.index,
                                            ref.bytes,
                                          )),
                                          sessionId: active ?? '',
                                          messageId: m.id ?? '',
                                          index: ref.index,
                                          initialBytes: ref.bytes,
                                          onOpen: (bytes) => showDialog<void>(
                                            context: context,
                                            builder: (ctx) => Dialog(
                                              child: InteractiveViewer(
                                                child: Image.memory(bytes),
                                              ),
                                            ),
                                          ),
                                        ),
                                      if (m.text.isNotEmpty)
                                        m.role == 'user'
                                            ? Align(
                                                alignment:
                                                    Alignment.centerRight,
                                                child: Container(
                                                  decoration: BoxDecoration(
                                                    color: colors
                                                        .surfaceContainerHigh,
                                                    borderRadius:
                                                        BorderRadius.circular(
                                                          18,
                                                        ),
                                                  ),
                                                  padding:
                                                      const EdgeInsets.symmetric(
                                                        horizontal: 16,
                                                        vertical: 10,
                                                      ),
                                                  child: SelectableText(m.text),
                                                ),
                                              )
                                            : MessageMarkdown(
                                                data: m.text,
                                                localPathLinks: true,
                                                windowsLocalPaths: true,
                                                onOpenLink: (url) async {
                                                  try {
                                                    final uri = Uri.tryParse(
                                                      url,
                                                    );
                                                    if (uri != null &&
                                                        uri.scheme == 'pupu' &&
                                                        uri.host ==
                                                            'local-path') {
                                                      final path =
                                                          uri.queryParameters['path'] ??
                                                          '';
                                                      if (path.isNotEmpty) {
                                                        await WindowsShell.openLocalPath(
                                                          path,
                                                        );
                                                      }
                                                      return;
                                                    }
                                                    await WindowsShell.open(
                                                      url,
                                                    );
                                                  } on PlatformException catch (
                                                    error
                                                  ) {
                                                    final message =
                                                        error.message;
                                                    notify(
                                                      message != null &&
                                                              message.isNotEmpty
                                                          ? message
                                                          : tr('无法打开这个链接'),
                                                    );
                                                  } catch (_) {
                                                    notify(tr('无法打开这个链接'));
                                                  }
                                                },
                                                onQuote: secret || busy
                                                    ? null
                                                    : (quote) {
                                                        input.text =
                                                            '> ${quote.replaceAll("\n", "\n> ")}\n\n${input.text}';
                                                        focus.requestFocus();
                                                      },
                                              ),
                                      if (m.role == 'assistant' &&
                                          m.text.isNotEmpty)
                                        IconButton(
                                          tooltip: tr('复制这条消息'),
                                          visualDensity: VisualDensity.compact,
                                          icon: const Icon(
                                            Icons.copy_outlined,
                                            size: 15,
                                          ),
                                          onPressed: () async {
                                            await Clipboard.setData(
                                              ClipboardData(text: m.text),
                                            );
                                            if (mounted) notify(tr('已复制'));
                                          },
                                        ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ),
                          if (!secret && live != null)
                            ValueListenableBuilder<Uint8List?>(
                              valueListenable: live!.preview,
                              builder: (context, bytes, _) => Row(
                                children: [
                                  if (bytes != null)
                                    Padding(
                                      padding: const EdgeInsets.only(right: 10),
                                      child: Image.memory(
                                        bytes,
                                        width: 96,
                                        height: 64,
                                        gaplessPlayback: true,
                                        fit: BoxFit.contain,
                                        errorBuilder: (_, _, _) => const Icon(
                                          Icons.broken_image_outlined,
                                        ),
                                      ),
                                    ),
                                  Expanded(
                                    child: Text(
                                      bytes == null
                                          ? tr('画面仅在本机预览。选取一帧后，回到聊天确认发送。')
                                          : tr('发送时附上当前画面'),
                                    ),
                                  ),
                                  if (bytes != null) ...[
                                    IconButton(
                                      tooltip: tr('语音输入'),
                                      onPressed: busy ? null : dictate,
                                      icon: const Icon(Icons.mic_none),
                                    ),
                                    IconButton(
                                      tooltip: tr('自动朗读回复'),
                                      isSelected: readLiveReplies,
                                      onPressed: () {
                                        setState(
                                          () => readLiveReplies =
                                              !readLiveReplies,
                                        );
                                        if (!readLiveReplies) {
                                          unawaited(speak(''));
                                        }
                                      },
                                      icon: Icon(
                                        readLiveReplies
                                            ? Icons.volume_up
                                            : Icons.volume_off_outlined,
                                      ),
                                    ),
                                  ],
                                  IconButton(
                                    tooltip: tr('退出 Live'),
                                    onPressed: () => live?.close(),
                                    icon: const Icon(
                                      Icons.stop_screen_share_outlined,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          if (!busy && !secret && frame != null)
                            Row(
                              children: [
                                Image.memory(
                                  frame!,
                                  height: 72,
                                  width: 112,
                                  fit: BoxFit.contain,
                                ),
                                Expanded(child: Text(tr('本次发送将附上这张画面。'))),
                                IconButton(
                                  tooltip: tr('移除'),
                                  onPressed: () {
                                    setState(() => frame = null);
                                  },
                                  icon: const Icon(Icons.close),
                                ),
                              ],
                            ),
                          if (match != null)
                            TextButton.icon(
                              onPressed: () =>
                                  switchSession(active, refresh: true),
                              icon: const Icon(Icons.arrow_downward),
                              label: Text(tr('返回最新消息')),
                            ),
                          if (preparing) const LinearProgressIndicator(),
                          if (!secret && files.isNotEmpty)
                            SizedBox(
                              height: 52,
                              child: ListView(
                                scrollDirection: Axis.horizontal,
                                children: [
                                  for (final d in files)
                                    Padding(
                                      padding: const EdgeInsets.only(right: 6),
                                      child: InputChip(
                                        backgroundColor: d.isFailed
                                            ? colors.errorContainer
                                            : null,
                                        tooltip: d.reason ?? d.name,
                                        label: ConstrainedBox(
                                          constraints: const BoxConstraints(
                                            maxWidth: 240,
                                          ),
                                          child: Text(
                                            [d.name, ?d.reason].join(' · '),
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ),
                                        onDeleted: () =>
                                            setState(() => files.remove(d)),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          if (!busy && frame == null && live == null)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: Wrap(
                                spacing: 8,
                                children: [
                                  if (!secret) ...[
                                    IconButton(
                                      tooltip: tr('语音输入'),
                                      icon: const Icon(Icons.mic_none),
                                      onPressed: dictate,
                                    ),
                                    if (harness.imageInputSupported &&
                                        files.isEmpty &&
                                        !preparing)
                                      IconButton(
                                        tooltip: tr('实时协助（Live）'),
                                        icon: const Icon(
                                          Icons.screen_share_outlined,
                                        ),
                                        onPressed: capture,
                                      ),
                                    if (messages.any(
                                      (m) => m.role == 'assistant',
                                    ))
                                      IconButton(
                                        tooltip: tr('朗读回复'),
                                        icon: const Icon(
                                          Icons.volume_up_outlined,
                                        ),
                                        onPressed: () => speak(
                                          messages
                                              .lastWhere(
                                                (m) => m.role == 'assistant',
                                              )
                                              .text,
                                        ),
                                      ),
                                    if (speaking)
                                      IconButton(
                                        tooltip: tr('停止'),
                                        onPressed: () => speak(''),
                                        icon: const Icon(
                                          Icons.stop_circle_outlined,
                                        ),
                                      ),
                                  ],
                                  if (files.isEmpty)
                                    for (final action in harness.suggestions)
                                      ActionChip(
                                        label: Text(tr(action)),
                                        onPressed: () => send(action),
                                      ),
                                ],
                              ),
                            ),
                          const SizedBox(height: 10),
                          if (!harness.configuringModel && queue.isNotEmpty)
                            ConstrainedBox(
                              constraints: const BoxConstraints(maxHeight: 132),
                              child: ListView(
                                shrinkWrap: true,
                                children: [
                                  for (final item in queue.entries)
                                    queuedRow(item.key, item.value),
                                ],
                              ),
                            ),
                          CallbackShortcuts(
                            bindings: {
                              if (!secret)
                                const SingleActivator(
                                  LogicalKeyboardKey.keyV,
                                  control: true,
                                ): () => attach(
                                  harness.clipboardAttachments,
                                  paste: true,
                                ),
                            },
                            child: TextField(
                              key: ValueKey(secret),
                              controller: input,
                              focusNode: focus,
                              readOnly:
                                  busy && (!canQueue || stopping || secret),
                              obscureText: secret,
                              enableSuggestions: !secret,
                              autocorrect: !secret,
                              enableIMEPersonalizedLearning: !secret,
                              textInputAction: TextInputAction.send,
                              onSubmitted: send,
                              decoration: InputDecoration(
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(18),
                                ),
                                prefixIcon: secret
                                    ? null
                                    : IconButton(
                                        tooltip: tr('添加图片或文件'),
                                        icon: const Icon(Icons.attach_file),
                                        onPressed: enabled
                                            ? () => attach(
                                                harness.chooseAttachments,
                                              )
                                            : null,
                                      ),
                                hintText: secret
                                    ? tr('API 密钥')
                                    : busy && canQueue
                                    ? tr('我还在忙，回车可以把消息排队')
                                    : tr('给 Pupu 发消息'),
                                suffixIcon: IconButton(
                                  tooltip: busy ? tr('停止') : tr('发送'),
                                  onPressed: busy
                                      ? stop
                                      : () => send(input.text),
                                  icon: Icon(
                                    busy
                                        ? Icons.stop_rounded
                                        : Icons.arrow_upward_rounded,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
