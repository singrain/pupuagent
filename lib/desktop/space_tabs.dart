part of '../main.dart';

extension _SpaceTabs on _CompanionDesktopState {
  /// Space view: a slim toolbar + WKWebView.
  ///
  /// The toolbar is ours; every space needs the same actions.
  Widget _spaceView(CompanionSpace space) {
    final colors = PupuColors.of(context);
    final shared = _isSharedSpace(space);
    return Column(
      children: [
        // The toolbar is part of the window top: double-click zooms.
        GestureDetector(
          behavior: HitTestBehavior.translucent,
          onDoubleTap: () => unawaited(_native('zoomWindow')),
          child: Container(
            height: 44,
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: colors.border)),
            ),
            child: Row(
            children: [
              const SizedBox(width: 8),
              IconButton(
                tooltip: tr("返回聊天"),
                onPressed: () => _updateView(_backToChat),
                icon: const PupuIcon(PupuSymbol.back, size: 16),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: _spaceTabStrip(context),
              ),
              if (!shared)
                IconButton(
                  tooltip: tr("空间权限"),
                  onPressed: () => unawaited(_manageSpacePermissions(space)),
                  icon: const PupuIcon(PupuSymbol.settings, size: 16),
                ),
              IconButton(
                tooltip: tr("重新加载页面"),
                onPressed: () => unawaited(_native('reloadSpace', space.id)),
                icon: const PupuIcon(PupuSymbol.refresh, size: 16),
              ),
              if (!shared) ...[
                // Updating the data is a chat action and may need command approval.
                TextButton.icon(
                  onPressed: _reloadActiveSpace,
                  style: TextButton.styleFrom(
                    foregroundColor: colors.secondary,
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(8),
                    ),
                  ),
                  icon: const PupuIcon(PupuSymbol.chat, size: 15),
                  label: Text(tr("立即更新"), style: PupuType.label(context)),
                ),
                const SizedBox(width: 4),
                // The dashboard is the user's own file on disk: offer a way straight there.
                IconButton(
                  tooltip: tr("打开所在文件夹"),
                  onPressed: () => _openSpaceFolder(space),
                  icon: const PupuIcon(PupuSymbol.folder, size: 16),
                ),
              ],
              const SizedBox(width: 12),
            ],
          ),
        ),
        ),
        Expanded(
          // Already open in its own window: don't render a second copy (localStorage
          // diverges).
          child: _detachedSpaces.contains(space.id)
              ? _spaceDetachedNotice(space)
              : AppKitView(
                  // Key includes the space id: otherwise Flutter reuses the old AppKitView
                  // across tabs. Shared space gets a revision when a menu action opens a
                  // fresh entry URL (create/join).
                  key: ValueKey(
                    shared
                        ? 'space-${space.id}-$_sharedSpaceRevision'
                        : 'space-${space.id}',
                  ),
                  viewType: 'pupu/space',
                  creationParams: {
                    'spaceId': space.id,
                    'path': space.path,
                    'title': _spaceTitle(space),
                    'tasks': space.tasks,
                    if (shared)
                      'webURL': _sharedSpaceViewUrl ?? _sharedSpaceUrl(),
                  },
                  creationParamsCodec: const StandardMessageCodec(),
                ),
        ),
      ],
    );
  }

  /// Placeholder when the space is detached into its own window.
  ///
  /// One line and an entry, honest over two disagreeing views.
  Widget _spaceDetachedNotice(CompanionSpace space) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            tr("这个空间在独立窗口里开着"),
            style: PupuType.hint(context),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: () => unawaited(_openSpaceInWindow(space)),
            child: Text(tr("把窗口唤到前面")),
          ),
        ],
      ),
    );
  }

  /// Space tab bar.
  ///
  /// One tab per space, click to switch, middle-click or × to close; shown even with
  /// one tab.
  Widget _spaceTabStrip(BuildContext context) {
    final colors = PupuColors.of(context);
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      // Not ClampingScrollPhysics: the bounce only appears when scrollable.
      child: Row(
        children: [
          for (var i = 0; i < _spaceTabs.length; i += 1)
            _spaceTab(context, i, colors),
        ],
      ),
    );
  }

  Widget _spaceTab(BuildContext context, int index, PupuColors colors) {
    final id = _spaceTabs[index];
    final space = _spaces.where((item) => item.id == id).firstOrNull;
    final active = index == _spaceTabIndex;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: InkWell(
        onTap: () => _updateView(() => _spaceTabIndex = index),
        borderRadius: BorderRadius.circular(7),
        child: Container(
          constraints: const BoxConstraints(maxWidth: 200),
          padding: const EdgeInsets.only(left: 10, right: 4, top: 5, bottom: 5),
          decoration: BoxDecoration(
            color: active ? colors.selected : Colors.transparent,
            borderRadius: BorderRadius.circular(7),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      space == null ? tr("空间") : _spaceTitle(space),
                      style: PupuType.label(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    // When it updates itself: no line for spaces without scheduled tasks.
                    if (_spaceSchedules[id] != null)
                      Text(
                        _spaceSchedules[id]!,
                        style: PupuType.hint(context),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                  ],
                ),
              ),
              const SizedBox(width: 2),
              // Detach to its own window: only the current tab gets this, or the row becomes
              // an icon wall.
              if (active && space != null)
                InkWell(
                  key: ValueKey('space-detach-${space.id}'),
                  onTap: () => unawaited(_openSpaceInWindow(space)),
                  borderRadius: BorderRadius.circular(4),
                  child: Padding(
                    padding: const EdgeInsets.all(3),
                    child: PupuIcon(PupuSymbol.expand, size: 11, color: colors.muted),
                  ),
                ),
              // Close button on the current tab only: × on every tab reads as a row of deletes.
              if (active)
                InkWell(
                  onTap: () => _updateView(() => _closeSpaceTab(id)),
                  borderRadius: BorderRadius.circular(4),
                  child: Padding(
                    padding: const EdgeInsets.all(3),
                    child: PupuIcon(PupuSymbol.close, size: 12, color: colors.muted),
                  ),
                )
              else
                const SizedBox(width: 18),
            ],
          ),
        ),
      ),
    );
  }

  /// Ask for a data update separately from reloading the current document.
  ///
  /// Don't spawn scripts here — one execution path via command approval.
  void _reloadActiveSpace() {
    final space = _activeSpace;
    if (space == null || _isSharedSpace(space)) return;
    // Hand it to the chat either way: with a script, run it with approval; without,
    // the model decides.
    //
    // Don't reload the page as fake progress: reloading the same file is not an update.
    final script = space.refresh;
    // Hide the view for chat, keep the tab: the user comes back to see the result.
    _updateView(_backToChat);
    unawaited(
      _send(
        script.isEmpty
            ? tr('帮我把「{0}」这个空间更新一下。目录：{1}。它没声明刷新脚本，你看怎么更新合适。', [
                space.title,
                space.path,
              ])
            : tr('跑一下「{0}」的刷新脚本 {1}。目录：{2}', [
                space.title,
                script,
                space.path,
              ]),
      ),
    );
  }
}
