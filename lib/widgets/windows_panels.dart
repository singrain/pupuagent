import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../agent/windows_shell.dart';
import '../l10n/pupu_localizations.dart';
import 'pupu_channel_binding.dart';
import 'weixin_binding.dart';

enum WindowsPanel {
  tasks('查看任务', Icons.alarm_outlined),
  spaces('空间', Icons.dashboard_outlined),
  channels('随身连接', Icons.devices_outlined),
  remote('网页连接', Icons.language),
  hub('Pupu 总控', Icons.hub_outlined),
  pet('桌面宠物', Icons.pets_outlined),
  models('管理模型', Icons.tune),
  model('连接一个模型', Icons.psychology_outlined),
  system('系统设置', Icons.settings_outlined);

  const WindowsPanel(this.label, this.icon);
  final String label;
  final IconData icon;
}

class WindowsPanelDialog extends StatefulWidget {
  const WindowsPanelDialog({
    super.key,
    required this.panel,
    required this.harness,
  });
  final WindowsPanel panel;
  final CompanionHarness harness;
  @override
  State<WindowsPanelDialog> createState() => _PanelState();
}

class _PanelState extends State<WindowsPanelDialog> {
  CompanionHarness get h => widget.harness;
  List<CompanionTask> tasks = [];
  List<CompanionSpace> spaces = [];
  Map<String, dynamic>? channels;
  bool busy = false, refreshPending = false;
  String? error;
  int? loginStart;
  int sharedAttention = 0;
  bool sharedAvailable = false;

  @override
  void initState() {
    super.initState();
    if (widget.panel == WindowsPanel.channels) h.onChannelStatus = refresh;
    if (widget.panel == WindowsPanel.spaces) h.onSharedSpace = refresh;
    refresh();
  }

  @override
  void dispose() {
    if (widget.panel == WindowsPanel.channels) h.onChannelStatus = null;
    if (widget.panel == WindowsPanel.spaces) h.onSharedSpace = null;
    super.dispose();
  }

  Future<void> refresh([Future<void> Function()? before]) async {
    if (busy) {
      refreshPending = true;
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await before?.call();
      if (!mounted) return;
      switch (widget.panel) {
        case WindowsPanel.system:
          loginStart = await WindowsShell.loginStart();
        case WindowsPanel.tasks:
          final items = <CompanionTask>[];
          int offset = 0;
          while (mounted) {
            final page = await h.listTasks(offset: offset);
            items.addAll(page.tasks);
            final next = page.nextOffset;
            if (next == null || next <= offset) break;
            offset = next;
          }
          tasks = items;
        case WindowsPanel.spaces:
          spaces = await h.listSpaces();
          try {
            final shared = await h.sharedSpaceStatus();
            sharedAttention = shared.attention;
            sharedAvailable = shared.available;
          } catch (_) {
            sharedAttention = 0;
            sharedAvailable = false;
          }
        case WindowsPanel.channels:
          channels = await h.channelState();
        default:
          break;
      }
    } catch (_) {
      error = widget.panel == WindowsPanel.system
          ? tr('设置没能保存，请重试。')
          : tr('连接未就绪');
    } finally {
      if (mounted) {
        setState(() => busy = false);
        if (refreshPending) {
          refreshPending = false;
          refresh();
        }
      }
    }
  }

  Future<void> add() async {
    final path = await WindowsShell.pickSpace();
    if (path == null || !mounted) return;
    final result = await h.addSpace(path: path);
    if (result['ok'] != true) {
      error = switch (result['error']) {
        'DUPLICATE' => tr('这个目录已经在空间里了'),
        'NO_ENTRY' => tr('目录里没有 index.html'),
        _ => tr('连接未就绪'),
      };
    }
  }

  Future<String> boardsUrl({String? dialog}) async {
    var base = 'http://127.0.0.1:39431/boards';
    try {
      final status = await h.remoteControl('status');
      final local = status['localURL'];
      if (local is String && local.isNotEmpty) base = '$local/boards';
    } catch (_) {}
    return dialog == null ? base : '$base?dialog=$dialog';
  }

  Future<bool> confirm(String action, String title) async =>
      await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(action),
          content: Text(title),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(tr('关闭')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;

  List<Widget> content() {
    switch (widget.panel) {
      case WindowsPanel.system:
        return [
          SwitchListTile(
            title: Text(tr('登录 Windows 时启动 Pupu')),
            subtitle: Text(
              loginStart == -1
                  ? tr('请先安装 Pupu，再从安装目录启动。')
                  : tr('登录后在系统托盘运行，不自动打开聊天窗口。'),
            ),
            value: loginStart == 1,
            onChanged: loginStart == null || loginStart == -1 || busy
                ? null
                : (enabled) => refresh(() async {
                    await WindowsShell.loginStart(enabled);
                  }),
          ),
        ];
      case WindowsPanel.tasks:
        return [
          if (!busy && tasks.isEmpty && error == null)
            Text(tr('当前没有定时任务。直接跟我说要提醒什么就行。')),
          for (final task in tasks)
            ListTile(
              title: Text(task.title ?? task.text ?? task.id),
              subtitle: Text(
                [
                  if (task.dueAt != null)
                    task.dueAt!.toLocal().toString().split('.').first,
                  ?task.result,
                ].join('\n'),
              ),
              trailing: TextButton(
                onPressed: () async {
                  if (await confirm(
                        tr('取消任务'),
                        task.title ?? task.text ?? task.id,
                      ) &&
                      mounted) {
                    await refresh(
                      () => h.taskAction('cancel', taskId: task.id),
                    );
                  }
                },
                child: Text(tr('取消任务')),
              ),
            ),
        ];
      case WindowsPanel.spaces:
        return [
          if (sharedAvailable)
            ListTile(
              key: const ValueKey('windows-shared-space-entry'),
              leading: const Icon(Icons.public_outlined),
              title: Text(tr('共享空间')),
              subtitle: Text(tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。')),
              trailing: sharedAttention > 0
                  ? Container(
                      key: const ValueKey('windows-shared-space-dot'),
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: Theme.of(context).colorScheme.error,
                        shape: BoxShape.circle,
                      ),
                    )
                  : null,
              onTap: () => refresh(
                () async => WindowsShell.openSpace(await boardsUrl()),
              ),
            ),
          ListTile(
            leading: const Icon(Icons.add_box_outlined),
            title: Text(tr('创建共享空间')),
            onTap: () => refresh(
              () async => WindowsShell.openSpace(
                await boardsUrl(dialog: 'create'),
              ),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.login_outlined),
            title: Text(tr('加入共享空间')),
            onTap: () => refresh(
              () async => WindowsShell.openSpace(await boardsUrl(dialog: 'join')),
            ),
          ),
          const Divider(),
          ListTile(
            leading: const Icon(Icons.create_new_folder_outlined),
            title: Text(tr('打开本地空间')),
            subtitle: Text(tr('目录里要有 index.html。')),
            onTap: () => refresh(add),
          ),
          for (final s in spaces)
            ListTile(
              title: Text(s.title),
              subtitle: Text(s.path, overflow: TextOverflow.ellipsis),
              onTap: () => refresh(
                () async => WindowsShell.openSpace(await h.localSpaceUrl(s.id)),
              ),
              trailing: IconButton(
                tooltip: tr('移除'),
                icon: const Icon(Icons.remove_circle_outline),
                onPressed: () async {
                  if (await confirm(tr('移除'), s.title) && mounted) {
                    await refresh(() async {
                      if (!await h.removeSpace(s.id)) {
                        throw StateError('remove');
                      }
                    });
                  }
                },
              ),
            ),
        ];
      case WindowsPanel.channels:
        return [
          WeixinBinding(status: channels, action: h.weixin, onRefresh: refresh),
          const Divider(height: 32),
          WecomBinding(
            status: channels,
            busy: busy,
            onRefresh: refresh,
            onConnect: (id, key) async {
              await h.channelConnect(botId: id, secret: key);
              if (mounted) await refresh();
            },
            onDisconnect: (forget) =>
                refresh(() => h.channelDisconnect(forget: forget)),
          ),
        ];
      default:
        return [];
    }
  }

  @override
  Widget build(BuildContext context) => Dialog(
    child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 540, maxHeight: 580),
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    tr(widget.panel.label),
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                IconButton(
                  tooltip: tr('刷新'),
                  onPressed: busy ? null : refresh,
                  icon: const Icon(Icons.refresh),
                ),
                IconButton(
                  tooltip: tr('关闭'),
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
            if (busy) const LinearProgressIndicator() else const Divider(),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            Flexible(
              child: IgnorePointer(
                ignoring: busy,
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  children: content(),
                ),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
