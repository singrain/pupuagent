part of '../main.dart';

extension _TaskPage on _CompanionDesktopState {
  /// Opens the read-only task list.
  ///
  /// Deliberately not routed through _send: nothing is sent, no turn starts, `busy` is untouched,
  /// and no cancel/abort/leaveDetail runs just to obtain data. The page is entered the same way as
  /// the other informational pages, so closing it restores the chat — draft included.
  Future<void> _openTaskPage() async {
    _viewRevision++;
    _updateView(() {
      _settings = false;
      _conversation ??= (reply: _reply, message: _lastMessage);
      _detailTitle = tr("任务");
      _taskView = true;
      _memoryView = false;
      _abilityView = false;
      _taskFinishedExpanded = false;
      _taskLoading = false;
      _taskItems = [];
      _taskTotal = 0;
      _taskNextOffset = null;
      _taskError = null;
    });
    await _loadTasks();
  }

  /// Reads one page. A failure is shown as a failure: there is no falling back to parsing a
  /// natural-language list, and no task is run to find out what is scheduled.
  Future<void> _loadTasks({int offset = 0}) async {
    if (_taskLoading) return;
    final revision = _viewRevision;
    final request = ++_taskRequest;
    _updateView(() {
      _taskLoading = true;
      _taskError = null;
    });
    try {
      final page = await _harness.listTasks(offset: offset, limit: 50);
      if (!mounted ||
          request != _taskRequest ||
          revision != _viewRevision ||
          !_taskView) {
        return;
      }
      _updateView(() {
        // The set is live and can shift between pages, so a fresh load replaces everything and a
        // following page only adds ids that are not already on screen.
        if (offset == 0) {
          _taskItems = page.tasks;
        } else {
          final seen = _taskItems.map((item) => item.id).toSet();
          _taskItems = [
            ..._taskItems,
            ...page.tasks.where((item) => !seen.contains(item.id)),
          ];
        }
        _taskTotal = page.total;
        _taskNextOffset = page.nextOffset;
        _taskLoading = false;
      });
    } catch (error) {
      if (!mounted ||
          request != _taskRequest ||
          revision != _viewRevision ||
          !_taskView) {
        return;
      }
      _updateView(() {
        _taskLoading = false;
        _taskError = error is UnimplementedError
            ? tr("这条只读任务接口后端还没接通，所以现在看不到列表。")
            : tr("任务列表没取到，稍后再试。");
      });
    }
  }

  /// running / pending / everything else — the three groups the contract asks for. An unknown
  /// status lands in "other" and is labelled with its raw value rather than being guessed.
  String _taskGroupOf(CompanionTask task) => switch (task.status) {
    'running' => 'running',
    'pending' || 'waiting_approval' || 'waiting_environment' => 'pending',
    _ => 'other',
  };

  /// Approval is void once granted; the card must not keep showing waiting for approval.
  bool _approvalExpired(CompanionTask task) =>
      task.status == 'waiting_approval' &&
      task.approval != null &&
      (task.approval!['expiresAt'] as num? ?? double.infinity) <=
          DateTime.now().millisecondsSinceEpoch;

  Widget _taskStatusChip(CompanionTask task) => switch (task.status) {
    'running' => PupuBadge(tr("运行中"), tone: PupuTone.information),
    'pending' => PupuBadge(tr("待执行")),
    'waiting_approval' =>
      _approvalExpired(task)
          ? PupuBadge(tr("授权已过期"), tone: PupuTone.error)
          : PupuBadge(tr("等待授权"), tone: PupuTone.information),
    'waiting_environment' => PupuBadge(tr("等待环境恢复")),
    'needs_verification' => PupuBadge(tr("需要核对结果")),
    'budget_exhausted' => PupuBadge(tr("任务额度已用完")),
    'completed' => PupuBadge(tr("已完成"), tone: PupuTone.success),
    'failed' => PupuBadge(tr("失败"), tone: PupuTone.error),
    'cancelled' => PupuBadge(tr("已取消")),
    null => PupuBadge(tr("未知")),
    _ => PupuBadge(tr("未知：{0}", [task.status])),
  };

  /// Let the user change a reminder's destination.
  ///
  /// Candidates come from the backend, deliverable only (this machine + bound sessions);
  /// never unbound channels.
  Future<void> _changeTaskChannel(CompanionTask task) async {
    List<CompanionDeliveryOption> options;
    try {
      options = await _harness.deliveryOptions();
    } catch (_) {
      if (mounted) _toast(tr("暂时读不到可用的提醒渠道。"));
      return;
    }
    if (!mounted) return;
    if (options.length <= 1) {
      _toast(tr("目前只有本机可提醒。接入渠道后这里会多出选项。"));
      return;
    }
    final current = options.firstWhere(
      (item) =>
          item.channelId == task.targetChannelId &&
          (task.target?['chatKey'] == null ||
              item.chatKey == task.target?['chatKey']),
      orElse: () => options.first,
    );
    final picked = await showDialog<CompanionDeliveryOption>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(tr("提醒发到哪里")),
        content: SizedBox(
          width: 380,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                tr("到点时这条提醒发去你选的地方。选不了的地方说明还没接入。"),
                style: PupuType.hint(context),
              ),
              const SizedBox(height: 8),
              for (final option in options)
                RadioListTile<String>(
                  value: option.channelId + option.chatKey,
                  // ignore: deprecated_member_use
                  groupValue: current.channelId + current.chatKey,
                  // ignore: deprecated_member_use
                  onChanged: (_) => Navigator.of(dialogContext).pop(option),
                  title: Text(
                    option.isLocal ? tr("本机") : option.label,
                    style: PupuType.body(context),
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(tr("取消")),
          ),
        ],
      ),
    );
    if (picked == null || !mounted) return;
    final ok = await _harness.setTaskChannel(
      task.id,
      picked.channelId,
      chatKey: picked.chatKey,
    );
    if (!mounted) return;
    if (!ok) {
      _toast(tr("没改成：这个渠道暂时没有可用的会话。"));
      return;
    }
    await _loadTasks();
  }

  Future<void> _reviewTask(CompanionTask task) async {
    final approval = task.approval;
    if (approval == null) return;
    final windows = (approval['windows'] as List? ?? [])
        .whereType<Map>()
        .toList();
    int? selected = windows.length == 1
        ? windows.first['windowId'] as int?
        : null;
    final decision = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: Text(approval['title'] as String? ?? tr("等待授权")),
          content: SizedBox(
            width: 460,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    task.title ?? task.text ?? '',
                    style: PupuType.section(context),
                  ),
                  const SizedBox(height: 12),
                  SelectableText(
                    approval['detail'] as String? ?? '',
                    style: PupuType.body(context),
                  ),
                  if (windows.isNotEmpty)
                    DropdownButton<int>(
                      isExpanded: true,
                      value: selected,
                      hint: Text(tr("目标窗口")),
                      items: windows
                          .map(
                            (w) => DropdownMenuItem<int>(
                              value: w['windowId'] as int,
                              child: Text(
                                '${w['title'] ?? ''} · #${w['windowId']} ${w['description'] ?? ''}',
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          )
                          .toList(),
                      onChanged: (value) => update(() => selected = value),
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text(tr("返回")),
            ),
            TextButton(
              onPressed: () =>
                  Navigator.pop(dialogContext, {'approved': false}),
              child: Text(tr("停止任务")),
            ),
            TextButton(
              onPressed: windows.isNotEmpty && selected == null
                  ? null
                  : () => Navigator.pop(dialogContext, {
                      'approved': true,
                      'windowId': selected,
                    }),
              child: Text(tr("确认这次操作")),
            ),
            if (approval['canTrust'] == true)
              TextButton(
                onPressed: windows.isNotEmpty && selected == null
                    ? null
                    : () => Navigator.pop(dialogContext, {
                        'approved': true,
                        'trust': true,
                        'windowId': selected,
                      }),
                child: Text(tr("始终允许此操作（准确参数）")),
              ),
          ],
        ),
      ),
    );
    if (decision == null) return;
    try {
      await _harness.taskAction(
        'decide',
        decision: {
          'taskId': task.id,
          'approvalId': approval['id'],
          'version': approval['version'],
          ...decision,
        },
      );
      await _loadTasks();
    } catch (_) {
      if (mounted) _toast(tr("确认已过期，请刷新任务列表。"));
    }
  }

  Future<void> _manualTask(
    CompanionTask task,
    String action,
    String label,
  ) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(label),
        content: Text(task.title ?? task.text ?? task.id),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(tr('取消')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(label),
          ),
        ],
      ),
    );
    if (!mounted || confirmed != true) return;
    try {
      await _harness.taskAction(
        action,
        taskId: task.id,
        decision: task.occurrence,
      );
    } catch (error) {
      if (mounted) {
        _toast(
          error.toString().contains('DELIVERY_FAILED')
              ? tr('没有确认送达')
              : tr('确认已过期，请刷新任务列表。'),
        );
      }
    }
    if (mounted) await _loadTasks();
  }

  Widget _taskCard(CompanionTask task) {
    final title = (task.title ?? task.text ?? '').trim();
    final meta = <String>[
      if (task.dueAt != null) tr("时间 {0}", [companionTimeLabel(task.dueAt!)]),
      if (task.repeatedFailure) tr('连续失败'),
      if (task.repeatMinutes != null) tr("每 {0} 分钟", [task.repeatMinutes]),
      if (task.nextAttemptAt != null && task.nextAttemptAt != task.dueAt)
        tr("下次 {0}", [companionTimeLabel(task.nextAttemptAt!)]),
      // Runs is more useful than retries: repeating tasks reset retries, so daily failures show 0.
      if (task.runs != null && task.runs! > 1)
        tr("已运行 {0} 次", [task.runs])
      else if (task.attempts != null)
        tr("尝试 {0} 次", [task.attempts]),
      if (task.deliveryStatus != null)
        tr("投递 {0}", [
          switch (task.deliveryStatus) {
            'queued' => tr("已排队"),
            'received' => tr("已接收"),
            'failed' => tr('没有确认送达'),
            _ => task.deliveryStatus,
          },
        ]),
      if (task.kind != null)
        switch (task.kind) {
          'reminder' => tr("提醒"),
          'action' => tr("执行任务"),
          'codex_notify' => tr("协作通知"),
          _ => tr("类型 {0}", [task.kind]),
        },
      if (task.kind == 'reminder')
        tr("发到 {0}", [
          switch (task.targetChannelId) {
            'local' => tr("本机"),
            'wecom' => tr("企业微信"),
            'weixin' => tr('微信'),
            'feishu' => tr("飞书"),
            final other => other,
          },
        ]),
    ];
    final result = task.result?.trim();
    return PupuPanel(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Text(
                  title.isEmpty ? tr("未命名任务") : title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    color: PupuColors.of(context).text,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              _taskStatusChip(task),
            ],
          ),
          if (meta.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 5),
              child: Text(meta.join(' · '), style: PupuType.hint(context)),
            ),
          if (task.canResend)
            TextButton(
              onPressed: () => _manualTask(task, 'resend', tr('仅补发结果')),
              child: Text(tr('仅补发结果')),
            ),
          if (task.canTrigger)
            TextButton(
              onPressed: () => _manualTask(
                task,
                'manual',
                task.status == 'failed' ? tr('重试') : tr('立即执行'),
              ),
              child: Text(task.status == 'failed' ? tr('重试') : tr('立即执行')),
            ),
          if (task.status == 'waiting_approval' && task.approval != null)
            TextButton(
              onPressed: _approvalExpired(task)
                  ? null
                  : () => unawaited(_reviewTask(task)),
              child: Text(tr("查看并确认")),
            ),
          if (['waiting_approval', 'waiting_environment'].contains(task.status))
            TextButton(
              onPressed: () async {
                await _harness.taskAction('cancel', taskId: task.id);
                await _loadTasks();
              },
              child: Text(tr("停止任务")),
            ),
          if (_approvalExpired(task))
            TextButton(
              onPressed: () async {
                await _harness.taskAction('refresh', taskId: task.id);
                await _loadTasks();
              },
              child: Text(tr("重新获取确认")),
            ),
          if (task.status == 'waiting_environment')
            TextButton(
              onPressed: () async {
                try {
                  await _harness.taskAction(
                    'retry_environment',
                    taskId: task.id,
                  );
                  await _loadTasks();
                } catch (_) {
                  if (mounted) _toast(tr("确认已过期，请刷新任务列表。"));
                }
              },
              child: Text(tr("环境恢复后继续")),
            ),
          // Reminders can move: only for tasks still pending (already-sent ones don't matter).
          if (task.kind == 'reminder' && task.status == 'pending')
            TextButton(
              onPressed: () => unawaited(_changeTaskChannel(task)),
              child: Text(tr("改提醒渠道")),
            ),
          if (task.history.isNotEmpty)
            ExpansionTile(
              key: PageStorageKey('pupu-task-history-${task.id}'),
              tilePadding: EdgeInsets.zero,
              dense: true,
              title: Text(tr('任务记录 · {0}', [task.history.length])),
              children: task.history.map((run) {
                final at = DateTime.tryParse(run['at'] ?? '');
                final status = switch (run['status']) {
                  'completed' => tr('已完成'),
                  'failed' => tr('失败'),
                  'retrying' => tr('正在重试'),
                  'needs_verification' => tr('需要核对结果'),
                  'waiting_environment' => tr('等待环境恢复'),
                  'waiting_approval' => tr('等待授权'),
                  'budget_exhausted' => tr('任务额度已用完'),
                  _ => tr('未知'),
                };
                return ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(
                    [
                      if (at != null) companionTimeLabel(at),
                      status,
                      if (run['reason'] is String) tr(run['reason']),
                      if (run['delivery'] == 'failed') tr('没有确认送达'),
                      ...?(run['issues'] as List?)?.whereType<String>(),
                    ].join(' · '),
                  ),
                );
              }).toList(),
            ),
          if (result != null && result.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                task.resultTruncated ? tr("{0}…（已截断）", [result]) : result,
                maxLines: 8,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 12,
                  color: PupuColors.of(context).secondary,
                  height: 1.35,
                ),
              ),
            ),
        ],
      ),
    );
  }

  /// The top row: earlier content is still in the backend; one click fetches another page.
  ///
  /// Manual, not auto on scroll: long sessions make auto-paging hard to control.
  /// A click is explicit: how much and when is visible.
  Widget _earlierRow() {
    final colors = PupuColors.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Center(
        child: _historyLoadingEarlier
            ? SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: colors.muted,
                ),
              )
            : TextButton(
                key: const ValueKey('load-earlier'),
                onPressed: _loadEarlierMessages,
                child: Text(tr("载入更早的消息"), style: PupuType.hint(context)),
              ),
      ),
    );
  }

  Widget _taskPageBody() {
    final hint = PupuType.hint(context);
    if (_taskLoading && _taskItems.isEmpty) {
      return Text(tr("正在读取任务列表…"), style: hint);
    }
    if (_taskError != null) {
      return PupuHint(
        _taskError!,
        tone: PupuTone.error,
        onRetry: _taskLoading ? null : () => unawaited(_loadTasks()),
      );
    }
    if (_taskItems.isEmpty) {
      return Text(tr("当前没有定时任务。直接跟我说要提醒什么就行。"), style: hint);
    }
    final children = <Widget>[
      Padding(
        padding: const EdgeInsets.only(bottom: 8),
        // scope 'current' is the live set: pending arrangements plus the records the store
        // retains. Only archived records are left out.
        child: Text(tr("待执行的安排与保留的记录，不含归档记录。"), style: hint),
      ),
    ];
    if (!_taskItems.any(
      (task) => [
        'running',
        'pending',
        'waiting_approval',
        'waiting_environment',
        'needs_verification',
        'budget_exhausted',
      ].contains(task.status),
    )) {
      children.add(
        Padding(
          padding: EdgeInsets.symmetric(vertical: 18),
          child: Text(
            tr("当前没有待执行任务"),
            style: TextStyle(
              fontSize: 14,
              color: PupuColors.of(context).secondary,
            ),
          ),
        ),
      );
    }
    for (final group in [
      ('running', tr("运行中")),
      ('pending', tr("待执行")),
      ('other', tr("其他")),
      ('finished', tr("已结束")),
    ]) {
      final items = _taskItems
          .where(
            (item) => group.$1 == 'finished'
                ? ['completed', 'failed', 'cancelled'].contains(item.status)
                : group.$1 == 'other'
                ? _taskGroupOf(item) == 'other' &&
                      ![
                        'completed',
                        'failed',
                        'cancelled',
                      ].contains(item.status)
                : _taskGroupOf(item) == group.$1,
          )
          .toList();
      if (items.isEmpty) continue;
      if (group.$1 == 'finished') {
        // Left-aligned like the other group headers: a bare TextButton stretches across the
        // column and centres its label, which made this one header look misplaced.
        children.add(
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () => _updateView(
                () => _taskFinishedExpanded = !_taskFinishedExpanded,
              ),
              icon: PupuIcon(
                _taskFinishedExpanded
                    ? PupuSymbol.chevronDown
                    : PupuSymbol.chevronRight,
                size: 16,
                color: PupuColors.of(context).secondary,
              ),
              label: Text(
                tr("已结束 · {0}", [items.length]),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: PupuColors.of(context).secondary,
                ),
              ),
            ),
          ),
        );
        if (_taskFinishedExpanded) children.addAll(items.map(_taskCard));
        continue;
      }
      children.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 5),
          child: Text(
            '${group.$2} · ${items.length}',
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: PupuColors.of(context).secondary,
            ),
          ),
        ),
      );
      children.addAll(items.map(_taskCard));
    }
    children.add(
      Padding(
        padding: const EdgeInsets.only(top: 3),
        child: Row(
          children: [
            Text(tr("共 {0} 条", [_taskTotal]), style: hint),
            const SizedBox(width: 8),
            TextButton(
              onPressed: _taskLoading ? null : () => unawaited(_loadTasks()),
              child: Text(tr("刷新")),
            ),
            if (_taskNextOffset != null)
              TextButton(
                onPressed: _taskLoading
                    ? null
                    : () => unawaited(_loadTasks(offset: _taskNextOffset!)),
                child: Text(tr("加载更多")),
              ),
          ],
        ),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    );
  }
}
