import 'l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:ui' show PlatformDispatcher;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'agent/choice_lifecycle.dart';
import 'agent/companion_harness.dart';
import 'agent/notice_queue.dart';
import 'agent/space_schedule.dart';
import 'agent/emoji_only.dart';
import 'agent/react_fold.dart';
import 'agent/session_order.dart';
import 'agent/pi_harness.dart';
import 'agent/history_merge.dart';
import 'agent/queued_attachments.dart';
import 'pupu/pupu_character.dart';
import 'pupu/pupu_painter.dart';
import 'pupu/pupu_wordmark.dart';
import 'widgets/message_markdown.dart';
import 'widgets/model_setup_dialog.dart';
import 'widgets/companion_image.dart';
import 'widgets/choice_card.dart';
import 'widgets/memory_page.dart';
import 'widgets/ability_center.dart';
import 'widgets/pupu_icon.dart';
import 'widgets/project_dialog.dart';
import 'widgets/pupu_settings.dart';
import 'widgets/thinking_indicator.dart';
import 'ui/pupu_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await PupuL10n.initialize();
  runApp(const PupuApp());
}

class PupuApp extends StatefulWidget {
  const PupuApp({super.key, this.harness});
  final CompanionHarness? harness;
  @override
  State<PupuApp> createState() => _PupuAppState();
}

class _PupuAppState extends State<PupuApp> with WidgetsBindingObserver {
  /// 外观：跟随系统 / 浅色 / 深色。
  ///
  /// 存在这里而不是设置页里：themeMode 是 MaterialApp 的参数，只有根组件能改它。
  /// 设置页通过 PupuThemeScope 把这个 setter 拿过去，改完立即生效，再异步存下来。
  ThemeMode _themeMode = ThemeMode.system;

  /// 语言偏好：`system` 跟随系统，其余是指定语言。
  ///
  /// 存的是偏好（可能是 system），不是解析后的语言：两者混在一起的话，
  /// 用户改成“跟随系统”之后就没法跟真实的语言选择区分开。
  String _localePreference = 'system';

  void _applyThemeMode(ThemeMode mode) {
    if (mode == _themeMode) return;
    setState(() => _themeMode = mode);
  }

  /// 切语言：在根上改，才能同时改掉 MaterialApp 的 locale 和所有 tr()。
  void _applyLocale(String preference) {
    if (preference == _localePreference) return;
    PupuL10n.applyPreference(preference, PlatformDispatcher.instance.locales);
    setState(() => _localePreference = preference);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeLocales(List<Locale>? locales) {
    setState(() => PupuL10n.followSystem(locales ?? []));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'pupu',
    theme: PupuTheme.light(),
    darkTheme: PupuTheme.dark(),
    // 用户选的，读不到就跟随系统。
    themeMode: _themeMode,
    locale: switch (PupuL10n.locale) {
      'zh-Hans' => const Locale.fromSubtags(
        languageCode: 'zh',
        scriptCode: 'Hans',
      ),
      'zh-Hant' => const Locale.fromSubtags(
        languageCode: 'zh',
        scriptCode: 'Hant',
      ),
      final language => Locale(language),
    },
    supportedLocales: const [
      Locale.fromSubtags(languageCode: 'zh', scriptCode: 'Hans'),
      Locale.fromSubtags(languageCode: 'zh', scriptCode: 'Hant'),
      Locale('en'),
      Locale('es'),
      Locale('pt'),
      Locale('ja'),
      Locale('ko'),
    ],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    home: PupuThemeScope(
      mode: _themeMode,
      onMode: _applyThemeMode,
      locale: _localePreference,
      onLocale: _applyLocale,
      child: CompanionDesktop(harness: widget.harness),
    ),
  );
}

/// 把当前外观和它的 setter 往下传。
///
/// 单独一个 InheritedWidget 而不是塞进某个已有的：主题只在设置页用一次，
/// 而它会重建整棵树——挂在通用的 context 上会把无关的部件也一起重建。
class PupuThemeScope extends InheritedWidget {
  const PupuThemeScope({
    super.key,
    required this.mode,
    required this.onMode,
    required this.locale,
    required this.onLocale,
    required super.child,
  });

  final ThemeMode mode;
  final ValueChanged<ThemeMode> onMode;

  /// 当前语言偏好（可能是 `system`）。切语言要从上往下改：
  /// MaterialApp 的 locale 在根上，子组件自己 setState 改不到它。
  final String locale;
  final ValueChanged<String> onLocale;

  static PupuThemeScope? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<PupuThemeScope>();

  @override
  bool updateShouldNotify(PupuThemeScope oldWidget) =>
      oldWidget.mode != mode || oldWidget.locale != locale;
}

class CompanionDesktop extends StatefulWidget {
  const CompanionDesktop({super.key, this.harness});
  final CompanionHarness? harness;
  @override
  State<CompanionDesktop> createState() => _CompanionDesktopState();
}

class _CompanionDesktopState extends State<CompanionDesktop>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  static const _desktop = MethodChannel('pupu/desktop');
  static const _petScale = 0.6;
  static const _petLeft = 130.0;
  static const _petTop = 410.0;
  static const _petWidth = 200 * _petScale;
  static const _petHeight = 180 * _petScale;
  late final CompanionHarness _harness;
  final _input = TextEditingController();
  final _previewInput = TextEditingController();
  late final _inputFocus = FocusNode(onKeyEvent: _handleInputKey);
  late final AnimationController _clock;
  PupuMood _mood = PupuMood.idle;
  // Read by the existing pet AnimatedBuilder, without rebuilding the chat.
  Offset _approach = Offset.zero;
  Offset? _dragImpulse;
  Rect? _desktopClip;
  String? _dockSide;
  bool _chat = false;

  /// 下一条消息走「计划模式」：输入框里挂着 #计划 标签时才为真，发出去就摘下。
  bool _planMode = false;

  /// 下一条消息走「三思」：真的想三轮，只有第三轮的内容算回答。与 [_planMode] 互斥。
  bool _tripleThink = false;

  /// 三思现在跑到第几轮。只给轮次和秒数，草稿内容一个字不上屏幕。
  CompanionThinkRound? _think;
  DateTime? _thinkStartedAt;
  Timer? _thinkTicker;

  /// Dock 上那个数字：没读的回复总条数，由后端算。
  int _unreadCount = 0;

  /// 有未读时要不要发系统通知。用户在设置里关掉后不再打扰。
  bool _notificationsEnabled = true;

  /// 已经为哪些会话发过通知。
  ///
  /// 靠它区分“新到的”和“本来就没读的”：每次刷新都对所有未读发一遍，
  /// 那个人就会每几秒收到一条同样的提醒。
  Set<String> _notifiedSessions = {};
  bool _expanded = false;
  String _displayMode = 'desktop';

  /// Mirrors the native setting. Default is on, matching the bundle: the app is a normal app until
  /// the user turns the Dock icon off.
  bool _dockIcon = true;

  /// 窗口左上角那个 X 该干什么：'' 还没问过 / 'collapse' 收起 / 'close' 只留 Dock 图标。
  /// 第一次点 X 的时候问一句，选完就存在原生那边，下次直接照做。
  String _closeAction = '';
  bool _closeAsking = false;

  /// 渠道绑定状态。null 表示还没读到，界面会显示「未连接」而不是假装已知。
  Map<String, dynamic>? _channelStatus;
  /// 手机远程连接是否开着。侧栏那行摘要要和企业微信一起算，
  /// 所以这里单独存一份，不依赖用户先点开设置页。
  bool _remoteOnline = false;
  bool _channelBusy = false;
  String? _channelError;
  double _islandBarHeight = 24;
  double _islandNotchWidth = 0;
  bool get _island => _displayMode == 'island';
  bool _settings = false;
  List<String> _folders = [];
  bool _foldersBusy = false;
  String? _foldersError;
  bool _detailFromSettings = false;
  String _voiceShortcut = 'control';
  bool _longPressVoice = true;
  int _voiceRevision = 0;
  bool _petVoiceHeld = false;
  bool _voiceListening = false;
  int? _voiceSession;
  String _voicePrefix = '';
  String _voiceSuffix = '';
  bool _historyLoading = false;
  int _historyRevision = 0;
  // 一窗历史的大小。长会话整份搬过进程边界要序列化 78MB、再在 UI 线程反序列化，
  // 打开一下卡几百毫秒；只取最近这一段，更早的按需再要。
  static const _historyWindow = 300;
  // 会话里一共多少条（不含还没取的更早部分），用来判断要不要给「载入更早」。
  int _historyTotal = 0;
  bool _historyLoadingEarlier = false;
  String? _historyError;
  String? _selectedSession;
  bool _viewingTask = false;
  // Read-only browsing never activates another PI session during an active turn.
  CompanionSession? _previewSession;
  List<CompanionMessage> _previewMessages = [];
  final _sessionDrafts = <String, String>{};
  // Quotes are part of a draft, not of the app: a snippet taken in one chat must
  // never show up as staged input in another one.
  final _sessionQuotes = <String, List<_Quote>>{};
  List<CompanionSession> _sessions = [];
  // 空间：侧边栏里那一组本地 H5 小应用。列表只存目录与显示信息，
  // 真正的页面在空间视图里加载。
  List<CompanionSpace> _spaces = [];
  bool _spacesLoading = false;
  // 两个分组都能折起来。默认展开，用户动过才记——
  // 所以缺省值就是 false，不替用户猜一个偏好。
  bool _sessionsCollapsed = false;
  bool _spacesCollapsed = false;
  // 当前打开的空间。非空时右侧主区域换成空间视图，聊天让位。
  /// 打开着的空间 tab，存的是 id 不是对象。
  ///
  /// 存对象的话，空间改名、改刷新脚本、或者被移除之后，tab 里还抱着一份旧副本：
  /// 标题不更新，点「立即更新」还会拿着已经过时的脚本路径去跑。存 id，每次从
  /// [_spaces] 里取最新那份，这类不一致就不可能发生。
  final List<String> _spaceTabs = [];
  int _spaceTabIndex = -1;

  /// 当前 tab 对应的空间。每次现取，不缓存。
  ///
  /// -1 表示「正在看聊天，空间视图收起来了」：tab 还在，只是不显示。
  /// 这是「返回聊天」和「关掉 tab」的区别——前者收起视图，后者真的关。
  CompanionSpace? get _activeSpace {
    if (_spaceTabIndex < 0 || _spaceTabIndex >= _spaceTabs.length) return null;
    final id = _spaceTabs[_spaceTabIndex];
    return _spaces.where((item) => item.id == id).firstOrNull;
  }
  // 空间页面发来的消息：页面用 window.webkit.messageHandlers.pupu 发，
  // 原生转到一个全局通道，这里按 kind 白名单处理。
  final _spaceEvents = MethodChannel('pupu/space-events');
  // 侧栏搜索：输入框只在要用的才展开，展开后列表换成结果。
  // 标题本地立刻过（这份列表手里就有，而且是刚改过名的那份），
  // 正文交给后端扫，扫不完会带着 partial 回来。
  bool _searchOpen = false;
  String _searchQuery = '';
  CompanionSearchResult _searchResult = CompanionSearchResult.empty;
  bool _searching = false;
  int _searchEpoch = 0;
  Timer? _searchTimer;
  final _searchController = TextEditingController();
  final _searchFocus = FocusNode();
  // Inline rename: one row at a time, and only in this (large-window) list. No extra
  // affordance is added on purpose — a double-click on the title is the whole gesture.
  String? _renamingSession;

  /// Rows whose delete control is revealed. Hover only, and the control keeps its width while
  /// hidden so revealing it cannot move the title — the UI contract forbids hover changing layout.
  final Set<String> _hoveredSessions = {};

  /// 刚删掉的会话。删除请求还在路上时，一次早出发的刷新可能带回行还在的旧快照；
  /// 那一行会重新冒出来（「删了又出来了」）。这里记一笔，刷新应用它。
  final Set<String> _deletedSessions = {};

  /// 每一行自己的离开延迟。
  ///
  /// 以前全页共用一个 Timer 和一个“待离开的 id”：鼠标划过好几行时，后一行的
  /// enter 会把前一行的定时器 cancel 掉，那一行就再也没人把它从 _hoveredSessions
  /// 里拿走了——图标就一直亮着。每行各管自己的，互不干扰。
  final Map<String, Timer> _hoverReset = {};
  final TextEditingController _renameController = TextEditingController();
  // Manual double-click detection. A GestureDetector(onDoubleTap) would make every
  // single tap wait for the double-tap timeout, which delays ordinary row selection.
  ({DateTime at, String id})? _lastRowTap;
  /// 空间行的双击改名。和会话同一套手动检测：GestureDetector(onDoubleTap)
  /// 会让每一次单击都等一个双击超时，普通选中就变迟了。
  ({DateTime at, String id})? _lastSpaceTap;
  String? _renamingSpace;
  final TextEditingController _spaceRenameController = TextEditingController();
  List<CompanionMessage> _thread = [];
  final _threadScroll = ScrollController();
  final _compactScroll = ScrollController();
  bool _openingChat = false;
  bool _busy = false;

  /// 窗口是否在前台。通知靠它判断「人到底在不在看」。
  bool _appActive = true;
  /// 当前这轮的任务清单。只在有清单时显示；跑完保留最后一次快照。
  CompanionPlan? _plan;

  /// 现在在跑的分身，每一项是它在做什么。空表示没有分身。
  ///
  /// 像三思那行「思考了第几轮」一样：用户得看得见有人在替他干活，
  /// 否则对着一个半天不动的主对话只能猜。
  List<String> _helperTasks = const [];

  /// 每几秒问一句「会话变了没」。后端没有推送通道，我另一头（派出去的活、
  /// 定时任务）干完会自己往会话里写一轮，界面不给它一条主动发现的路，人就
  /// 得等到自己下次说话才看得到。
  Timer? _idleWatch;

  /// 上一次看到的修订号。只拿它比对，所以不变就不重读。
  String? _seenRevision;
  String? _pendingDream;

  /// 这一轮开始的时间，给「让我想一下」算已跑多久用。
  /// 不能交给那个组件自己记：界面一重建就重新计时，跑五分钟会变回 0:00。
  DateTime? _turnStartedAt;
  bool get _working => _busy || _collaborationBusy || _harness.backgroundBusy;
  bool _showCompleted = false;
  // The completion mark now waits for the user. It used to fade after four seconds, so a
  // finished task looked the same as an idle one if the user happened to look away.
  void _completed() {
    setState(() => _showCompleted = true);
  }

  void _acknowledgeCompleted() {
    if (_showCompleted) setState(() => _showCompleted = false);
  }

  String _partial = '';

  /// 还没交给界面的流式片段。
  ///
  /// 一段回复里模型每秒能吐上百个 token，而屏幕一秒只刷得到几十帧；每个 token
  /// 都 setState 一次，多出来的重建没人看得见，只是把整页反复拆了重搭。这里先攒着，
  /// 每帧一次性交出去，文字不会少一个，重建次数却只跟帧率走。
  final _pendingPartial = _PartialBuffer();

  /// 模型的思考链。跟正文分开：它不是回答的一部分，混在一起用户分不清哪句是答案。
  final _pendingReasoning = _PartialBuffer();
  String _reasoningText = '';
  bool _reasoningOpen = false;
  /// 设置里的开关。默认关——默认打开会凭空多出很多字，反而干扰阅读。
  bool _showReasoning = false;
  bool _partialFlushScheduled = false;
  final _turnMessages = <String>[];
  // Messages typed while a turn is running. They are sent in order once the current
  // turn finishes instead of being dropped on the floor.
  /// 排队等这一轮结束后再发的消息。
  ///
  /// 它们不进消息流：还没轮到你说话的时候，气泡里就不应该出现你还没发出去的话。
  /// 每一条都带 id，因为编辑和删除要按条定位，而且删一条不能动到别条。
  final _queued = <_QueuedMessage>[];

  /// 输入框上方最多铺几条排队消息。超过这个数就只给一个入口，
  /// 否则队列一长，输入框会被顶出屏幕。
  static const _visibleQueued = 3;

  /// Text the user pulled out of earlier messages with the quote affordance.
  /// They ride in front of the next message as block quotes and are cleared by
  /// the same paths that clear the composer.
  final _quotes = <_Quote>[];

  /// Attachments staged for the next message. Each entry carries its own status, so a
  /// per-item failure is reported per item, and removing one only affects this local list
  /// — never anything already written into the session.
  final _pendingAttachments = <CompanionAttachmentDraft>[];
  // True while a collaboration turn started outside the app is running, so the card
  // can show progress even though the app never sent a request for it.
  bool _collaborationBusy = false;
  // Last native sleep/wake generation seen. Events carrying an older or equal number are
  // stale duplicates and are dropped instead of pausing or resuming the wrong moment.
  int _sleepGeneration = 0;

  /// Ids of the drafts in the send that is currently in flight, so a delivery result can only touch
  /// the attachments it actually belongs to. Matching by name used to rewrite same-named drafts that
  /// were never part of this send.
  final _sendingIds = <String>{};
  // 已经交出去、但还可能要报回结果的附件。发出时就从输入框拿掉了，
  // 后端随后报“拒绝”时得找得到原件才能把它放回去。
  final _dispatched = <CompanionAttachmentDraft>[];
  // The collaboration turn currently on screen, and the session this card is showing.
  // The CLI may target another chat without activating it, so both are needed to keep
  // a foreign turn out of this thread.
  String? _collaborationId;
  String? _activeSessionId;
  // Steering state: the run guidance may target, and what we asked it to queue. Only
  // the backend's "adopted" phase means it truly entered the turn.
  CompanionRun? _run;
  final _guidance = <String, String>{};
  // Which run/session each pending guidance belongs to, and where text returns when its
  // own session is not the one on screen. Both are cleared together with _guidance.
  final _guidanceSession = <String, String?>{};
  // Pictures that went out with a guidance: they left the composer on the ACK, so an
  // interrupted delivery has to be able to put them back where the text goes.
  final _guidanceAttachments = <String, List<CompanionAttachmentDraft>>{};
  // Why the last steering attempt was refused; shown verbatim instead of silently
  // sending the text as an ordinary message.
  String? _steerRefusal;

  /// 拒绝是从排队条点出来的，还是从输入框发出去的：两种情况下文字留在哪里不一样。
  bool _steerRefusalFromQueue = false;
  // Collaboration events arrive faster than a catalog answer returns, and separate
  // queries may answer out of order. One shared in-flight query plus a serial chain
  // keeps start/delta/done in arrival order and never drops the terminal one.
  Future<void> _collaborationChain = Future<void>.value();
  Future<void>? _identityQuery;
  int _sessionRevision = 0;
  List<String> _commandTrustedFolders = [];
  List<Map<String, dynamic>> _trustedOperations = [];
  double _press = 0;
  String _reply = tr("嗨，我是 pupu。点点我，或者跟我说句话。");
  String? _lastMessage;
  ({String reply, String? message})? _conversation;

  /// 哪些选择题已经选过了：卡片消息 id → 选中项的 label。
  ///
  /// 存在这里而不是写回 _thread，是因为它只决定卡片长什么样，不是对话内容：
  /// 真正选了什么，会在下面作为一条普通用户消息发出去、并落盘。
  final Map<String?, String> _choicesMade = {};

  /// The 查看任务 page. It is not a conversation: no message is sent and no turn is started, so
  /// it keeps its own state instead of borrowing the reply text.
  bool _taskView = false;
  bool _memoryView = false;
  bool _abilityView = false;
  bool _returnToAbility = false;
  bool _abilityFromSettings = false;
  final _folderSettingsKey = GlobalKey();
  final _commandSettingsKey = GlobalKey();
  final _operationSettingsKey = GlobalKey();
  final _connectionSettingsKey = GlobalKey();
  int _settingsNavigation = 0;
  String? _settingsSection;
  bool _taskFinishedExpanded = false;
  bool _taskLoading = false;
  int _taskRequest = 0;
  String? _taskError;
  List<CompanionTask> _taskItems = [];
  int _taskTotal = 0;
  int? _taskNextOffset;
  String? _detailTitle;
  int _viewRevision = 0;
  int _replyEpoch = 0;
  final _notices = NoticeQueue();
  CompanionNotice? get _notice => _notices.first;
  /// 排队的上限与挤掉计数都在 NoticeQueue 里。它是个单独的类，因为这段规则
  /// 值得被真的测到——写在 State 里就只能靠点界面验，抄一份到测试里测的是抄件。
  Timer? _moodTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _harness = widget.harness ?? PiHarness();
    // 消息气泡自己不知道 harness 在哪，开屏时把取图这件事交出去一次。
    CompanionImageLoader.register(
      (sessionId, messageId, index) =>
          _harness.messageImage(sessionId, messageId, index: index),
    );
    _reply = _harness.initialReply;
    // 三秒一次轻查询，只问修订号。忙的时候不问（那一轮结束时本来就会重读）。
    _idleWatch = Timer.periodic(
      const Duration(seconds: 3),
      (_) => unawaited(_watchForExternalWords()),
    );
    _harness.onReasoning = (delta) {
      if (!mounted || !_busy || !_showReasoning) return;
      _pendingReasoning.write(delta);
      // 跟正文一样攒到下一帧：思考时 token 更密，每个都 setState 会把整页反复重建。
      scheduleMicrotask(() {
        if (!mounted) return;
        final text = _pendingReasoning.take();
        if (text.isEmpty) return;
        setState(() {
          _reasoningText += text;
          _reasoningOpen = true;
        });
      });
    };
    _harness.onPartial = (delta) {
      if (mounted && _busy) {
        // 正文开始了，思考到此为止。把它收起来：读者接下来要看的是答案。
        if (_reasoningOpen) setState(() => _reasoningOpen = false);
        // 定稿轮开始吐字了：轮次状态行到此为止，接下来是回答本身。
        if (_think != null) {
          _thinkTicker?.cancel();
          setState(() => _think = null);
        }
        // Decide whether to follow *before* the new text grows the extent,
        // otherwise a reader who scrolled up looks like they are at the bottom.
        final followThread =
            _threadScroll.hasClients && _threadScroll.offset < 80;
        final followCompact = _nearCompactBottom();
        // 一段回复里模型每秒能吐几十上百个 token，屏幕一秒只刷得到几十帧。
        // 每个 token 都 setState 一次，多出来的那些重建根本没人看得见，只是
        // 把整页（消息列表、侧栏、输入框）反复拆了重搭——这就是边打边卡的原因。
        // 先攒着，到下一帧再一次性交给界面。
        _pendingPartial.write(delta);
        if (!_partialFlushScheduled) {
          _partialFlushScheduled = true;
          // 一个微任务挡在中间：同一批送到的 token 只重建一次。
          //
          // 这里不放 16ms 的定时器：那会把文字最晚压后一帧才上屏，看似没人
          // 看得出来，但滚动跟随、选中、测试都得跟着猜时机；微任务足够把
          // 同一批里冲进来的 token 合掉，又不会让内容迟到。
          scheduleMicrotask(() {
            _partialFlushScheduled = false;
            if (!mounted) return;
            final text = _pendingPartial.take();
            if (text.isEmpty) return;
            setState(() => _partial += text);
            if (_expanded) {
              if (followThread) _scrollToLatest();
            } else if (followCompact) {
              _jumpCompactToEnd();
            }
          });
        }
      }
    };
    _harness.onAssistantMessage = (text) {
      if (!mounted || !_busy) return;
      // A completed segment has to respect the same follow state as the deltas:
      // real PI emits message_end for every assistant segment, so jumping here
      // would yank a reader who scrolled up while the reply was still arriving.
      final followThread =
          _threadScroll.hasClients && _threadScroll.offset < 80;
      final followCompact = _nearCompactBottom();
      setState(() {
        // 空串只表示「这一段洗完了，什么也没剩」：它唯一的用处是把屏幕上
        // 已经流式显示出来的脏内容抹掉，不能当成一条空回复加到对话里。
        if (text.trim().isEmpty) {
          _partial = '';
          _pendingPartial.take();
          return;
        }
        // 贴表情那一轮：这段话就是那个表情。它已经挂在你说的话下面了，不能再拿它
        // 铺一条正文（小窗读的是 _turnMessages，两边得同时处理）。
        final echo = isReactionEcho(_thread, text);
        if (!echo) _turnMessages.add(text);
        _partial = '';
        _reasoningText = '';
        _reasoningOpen = false;
        // 这一段已经完整落地在 text 里了，窗口里残留的片段不能再带进下一段。
        _pendingPartial.take();
        if (_conversation == null && !_harness.sensitiveInput && !echo) {
          _thread = [..._thread, CompanionMessage('assistant', text)];
        }
      });
      if (_expanded && followThread) {
        _scrollToLatest();
      } else if (!_expanded && followCompact) {
        _jumpCompactToEnd();
      }
    };
    _harness.onActivity = () {
      if (mounted) {
        setState(() {
          if (_working) _showCompleted = false;
        });
        if (_taskView && !_taskLoading) unawaited(_loadTasks());
        if (!_busy &&
            !_harness.backgroundBusy &&
            _previewSession != null &&
            !_historyLoading) {
          unawaited(_selectSession(_previewSession));
        }
      }
    };
    // A collaboration turn (Codex bridge) starts outside the app, so the card follows
    // its events instead of a send.
    _harness.onCollaboration = _queueCollaboration;
    // 清单实时刷新。模型每勾一条就重画一次，用户能看到进度在走；
    // 历史里那份仍是切会话、重启后的权威，这里只影响眼前这个窗口。
    _harness.onPlan = (plan) {
      if (!mounted) return;
      // 历史已经被当前会话锁定过的话，别让一条旧事件把它抢回去。
      final current = _plan;
      if (current != null && current.sessionId != null && current.sessionId != _activeSessionId) {
        return;
      }
      setState(() => _plan = CompanionPlan(_activeSessionId, plan.steps));
    };
    // 分身派出去了 / 回来了。和后端保持一致：一个空列表就是都回来了。
    _harness.onHelper = (tasks) {
      if (!mounted) return;
      setState(() => _helperTasks = tasks);
    };
    _harness.onRemoteRead = (id) {
      if (!mounted) return;
      _notifiedSessions.remove(id);
      if (_pendingDream == id) setState(() => _pendingDream = null);
    };
    // 渠道会话在后台新建，当前窗口不会被拊走；只把侧栏列表刷新一下让它可被看见。
    _harness.onChannelStatus = () => unawaited(_loadChannels());
    _harness.onChannelSessions = () {
      if (!mounted) return;
      if (!_historyLoading) unawaited(_loadHistory(loadMessages: false));
      // 企微/飞书里来了新对话：重新数一下，而不是自己加一。
      unawaited(_refreshUnread());
    };
    _harness.onRun = (run) {
      // `ended` releases the binding: after that, guidance for this run is stale and a
      // late queued event must not resurrect the state.
      setState(() => _run = run.phase == 'ended' ? null : run);
    };
    _harness.onGuidance = _onGuidance;
    _harness.onReact = _onReact;
    _harness.onThinking = (step) {
      if (!mounted) return;
      // 只上轮次，不带草稿内容：中间两轮的字一个都不上屏幕。
      // 秒表在本地跑，每轮重新计时——它量的是「这一轮想了多久」，不是总共。
      _thinkTicker?.cancel();
      if (step.phase == 'done') {
        setState(() => _think = step);
        return;
      }
      setState(() {
        _think = step;
        _thinkStartedAt = DateTime.now();
      });
      _thinkTicker = Timer.periodic(const Duration(seconds: 1), (_) {
        if (!mounted) return;
        setState(() {});
      });
    };
    _harness.onAttachmentResult = (results) {
      if (!mounted) return;
      setState(() {
        for (final entry in results) {
          final id = entry['id'];
          // Only this send's own attachments; an id that was never part of it is not ours to change.
          if (id is! String || !_sendingIds.contains(id)) continue;
          final delivered = entry['delivered'] == true;
          // "prepared" means the request has been built but the provider has not been observed
          // accepting it yet — a long prompt can pre-fill for a while. Painting that as a failure
          // put "没有确认送达" on screen before the reply had even started. It stays a neutral
          // in-flight state instead; only a real per-item refusal fails here, and the fallback at
          // the end of the turn still catches a run that ends with no confirmation at all.
          final status = entry['status'];
          // The draft is already out of the composer (it left on send), so look it up in the
          // dispatced copies rather than only in the visible list.
          for (final draft in _dispatched) {
            if (draft.id != id) continue;
            if (status == 'prepared' && !delivered) {
              draft.status = 'sending';
              draft.reason = null;
              continue;
            }
            draft.status = delivered ? 'sent' : 'failed';
            draft.reason = delivered
                ? null
                : (entry['reason'] as String? ?? tr("没有确认送达"));
            // A refusal must be visible: put the file back in the composer with the reason
            // instead of letting it vanish after the backend said it never went out.
            if (!delivered && !_pendingAttachments.contains(draft)) {
              _pendingAttachments.add(draft);
            }
          }
        }
      });
    };
    _harness.onTransportLost = _onTransportLost;
    // The compact card can run for hours without ever opening the expanded window, so
    // the session identity is resolved at startup rather than on expand.
    unawaited(_ensureActiveSession());
    _harness.onNotice = (notice) {
      if (!mounted) return;
      // 重复的由队列自己挡掉；挤掉最旧的与计数也在那里。
      if (!_notices.add(notice)) return;
      setState(() {});
      if (notice.completed) _completed();
      // 后台跑完、或者需要人过目的事：重算一次未读数。
      unawaited(_refreshUnread());
      unawaited(_revealNotice());
    };
    // 启动时后端可能立即投递。等显示模式恢复后再决定是否展开。
    late final Future<List<void>> startup;
    _harness.onDream = (id) async {
      if (!mounted) return;
      setState(() => _pendingDream = id);
      await startup;
      if (!mounted || _pendingDream != id) return;
      if ((_island && !_chat && !_expanded) || !_canOpenDream(id)) {
        await _loadHistory(loadMessages: false);
        return;
      }
      await _openDream(id);
    };
    startup = Future.wait([_initializeHarness(), _loadDisplaySettings()]);
    unawaited(_loadVoiceSettings());
    unawaited(_loadDockIcon());
    unawaited(_loadCloseAction());
    // 侧栏那行要报当前连了哪些渠道，所以开屏就取一次，不等用户点开设置。
    unawaited(_loadChannels());
    // 侧栏两个分组的折叠状态与空间列表：开屏就取，打开窗口就看清有哪些。
    unawaited(_loadSidebarSections());
    unawaited(_loadSpaces());
    // 开屏就把界面偏好拉一次：思考开关默认关，但用户设过就得从第一轮开始算数。
    unawaited(_loadUiPrefs());
    _spaceEvents.setMethodCallHandler(_onSpaceMessage);
    unawaited(_refreshUnread());
    _clock = AnimationController(vsync: this, duration: const Duration(days: 1))
      ..repeat();
    _desktop.setMethodCallHandler((call) async {
      if (call.method == 'closeRequested') {
        // 第一次按 X：原生不知道该怎么办，交给这里的弹窗问一句。
        unawaited(_askCloseAction());
      }
      if (call.method == 'islandGeometry') {
        final info = Map<String, dynamic>.from(call.arguments as Map);
        setState(() => _readIslandGeometry(info));
      }
      if (call.method == 'sleepLifecycle') {
        await _onSleepLifecycle(call.arguments);
      }
      if (call.method == 'badgeCleared') {
        // 窗口真拿到焦点了：当前开着的那段会话就算看过了，然后重算总数。
        // 别的会话里的未读不受影响，所以这里不能直接清角标。
        unawaited(_markCurrentSeen());
      }
      if (call.method == 'notificationClicked') {
        // 点通知就是“我要看这条”：直接打开那个会话。
        final sessionId = call.arguments as String?;
        if (sessionId != null && sessionId.isNotEmpty) {
          unawaited(_openSessionById(sessionId));
        }
      }
      if (call.method == 'speechEvent') {
        final event = Map<String, dynamic>.from(call.arguments as Map);
        if (event['id'] != _voiceSession) return;
        if (event['text'] case final String text) {
          final value = '$_voicePrefix$text$_voiceSuffix';
          _writeComposer(value, caret: _voicePrefix.length + text.length);
        }
        if (event['recording'] case final bool recording) {
          setState(() => _voiceListening = recording);
        }
        if (event['error'] case final String message) _toast(message);
      }
      if (call.method == 'beginPetVoice') {
        _petVoiceHeld = true;
        setState(() => _press = 1);
        await _startVoice();
      }
      if (call.method == 'endPetVoice') {
        setState(() => _press = 0);
        await _endVoice();
      }
      if (call.method == 'beginVoice') await _startVoice();
      if (call.method == 'endVoice') await _endVoice();
      if (call.method == 'openSettings') await _openSettings();
      if (call.method == 'setExpanded') {
        await _setExpanded(call.arguments == true, notifyNative: false);
      }
      if (call.method == 'petMotion') {
        final sample = (call.arguments as List).cast<int>();
        final delta = Offset(sample[1].toDouble(), sample[2].toDouble());
        _approach = sample[0] == 1 ? delta / 13 : Offset.zero;
        _dragImpulse = sample[0] == 2 ? delta / 16 : null;
      }
      if (call.method == 'setPaused') {
        if (call.arguments == true) {
          _clock.stop();
        } else {
          _clock.repeat();
        }
      }
      if (call.method == 'releaseDockClip') {
        setState(() {
          _dockSide = null;
          _desktopClip = null;
        });
      }
      if (call.method == 'setDockClip') {
        final clip = call.arguments as Map<Object?, Object?>?;
        setState(() {
          _dockSide = clip?['side'] as String?;
          _desktopClip = clip == null
              ? null
              : Rect.fromLTWH(
                  (clip['x'] as num).toDouble(),
                  (clip['y'] as num).toDouble(),
                  (clip['w'] as num).toDouble(),
                  (clip['h'] as num).toDouble(),
                );
        });
      }
      if (call.method == 'closeChat') {
        _setChat(false);
      }
      if (call.method == 'openChat') {
        _setChat(true);
      }
      if (call.method == 'setMood') {
        _moodTimer?.cancel();
        setState(
          () => _mood = PupuMood.values.byName(call.arguments as String),
        );
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _syncRegions());
  }

  Future<void> _native(String method, [Object? arguments]) async {
    try {
      await _desktop.invokeMethod<void>(method, arguments);
    } on MissingPluginException {
      /* Widget previews run without the Mac shell. */
    }
  }

  void _readIslandGeometry(Map<String, dynamic> info) {
    final inset = (info['topInset'] as num?)?.toDouble() ?? 0;
    _islandBarHeight =
        (info['barHeight'] as num?)?.toDouble() ?? (inset > 0 ? inset : 24);
    _islandNotchWidth = (info['notchWidth'] as num?)?.toDouble() ?? 0;
  }

  Future<void> _loadSidebarSections() async {
    try {
      final info = await _desktop.invokeMapMethod<String, dynamic>(
        'getSidebarSections',
      );
      if (!mounted || info == null) return;
      setState(() {
        _sessionsCollapsed = info['sessionsCollapsed'] == true;
        _spacesCollapsed = info['spacesCollapsed'] == true;
      });
    } on MissingPluginException {
      /* Widget preview：默认都展开。 */
    }
  }

  Future<void> _setSidebarSection(String name, bool collapsed) async {
    setState(() {
      if (name == 'sessions') {
        _sessionsCollapsed = collapsed;
      } else {
        _spacesCollapsed = collapsed;
      }
    });
    try {
      await _desktop.invokeMethod('setSidebarSection', {
        'name': name,
        'collapsed': collapsed,
      });
    } on MissingPluginException {
      /* Widget preview：状态只活在本次运行。 */
    } catch (_) {
      // 存不进去不影响这次折叠，下次启动可能忘掉，但不阻塞用户。
    }
  }

  /// 读一次界面偏好。
  ///
  /// 不能开屏就直接发请求：harness 进程那时可能还没起来，`_request` 会直接抛
  /// `harness unavailable`，而这里又只能默默退回默认值——表现就是「明明开着，
  /// 重启后自己关了」。所以先等会话就绪，再不行就重试几次。
  Future<void> _loadUiPrefs() async {
    try { await _ensureActiveSession(); } catch (_) { /* 拿不到身份也不影响读偏好 */ }
    for (var attempt = 0; attempt < 3; attempt += 1) {
      try {
        final values = await _harness.uiPrefs();
        if (!mounted) return;
        final next = values['showReasoning'] == true;
        if (next != _showReasoning) setState(() => _showReasoning = next);
        // 外观跟着一起读：存在同一个文件里，分两次请求只是多走一趟。
        // 认不出的值当跟随系统，不让一个脏字段把界面锁死在某个模式。
        final mode = switch (values['themeMode']) {
          'light' => ThemeMode.light,
          'dark' => ThemeMode.dark,
          _ => ThemeMode.system,
        };
        PupuThemeScope.maybeOf(context)?.onMode(mode);
        // 语言和外观一起读：同一次请求里已经拿到了。
        // 认不出的值当跟随系统，不让一个脏字段把界面锁在某种语言上。
        PupuThemeScope.maybeOf(context)?.onLocale(values['locale'] as String? ?? 'system');
        // 通知开关：没存过就是开（DEFAULTS 也定的开）。
        if (values['notifications'] is bool && values['notifications'] != _notificationsEnabled) {
          setState(() => _notificationsEnabled = values['notifications'] as bool);
        }
        // 开关是开的时候要真的拥有系统授权，否则通知会静静地发不出去，
        // 而设置里显示着“已开启”。重复调用是安全的：系统已经问过就不再弹。
        if (_notificationsEnabled) unawaited(_native('requestNotificationAuth'));
        return;
      } catch (_) {
        // 读不到就过一会儿再试：进程刚起来的头几百毫秒会失败。
        await Future<void>.delayed(Duration(milliseconds: 400 * (attempt + 1)));
      }
    }
  }

  /// 通知开关。打开时顺带问一次系统权限——不问的话，
  /// 通知会静默地发不出去，而用户以为自己开了。
  Future<void> _setNotifications(bool value) async {
    setState(() => _notificationsEnabled = value);
    if (value) unawaited(_native('requestNotificationAuth'));
    try {
      await _harness.setUiPref('notifications', value);
    } catch (_) {
      if (mounted) setState(() => _notificationsEnabled = !value);
      _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  /// 切语言：先让根上改界面，再存盘；存不下就只提醒，不回滚。
  ///
  /// 不回滚是因为语言和外观一样：用户已经看到界面变了，突然跳回去更让人困惑。
  /// 下次启动读到旧值，他再改一次就好。
  Future<void> _changeLocale(String preference) async {
    PupuThemeScope.maybeOf(context)?.onLocale(preference);
    // 原生弹框（确认、权限、文件选择）有自己的一份文案，也要跟上。
    unawaited(_native('setUiLocale', PupuL10n.locale));
    try {
      await _harness.setUiPref('locale', preference);
    } catch (_) {
      _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  Future<void> _setShowReasoning(bool value) async {
    setState(() => _showReasoning = value);
    try {
      await _harness.setUiPref('showReasoning', value);
    } catch (_) {
      // 存不下就把界面改回去，否则下次开又是旧值，用户以为自己设过了。
      if (mounted) setState(() => _showReasoning = !value);
      _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  /// 当前外观，转成存盘用的字符串。
  String get _themeModeValue =>
      switch (PupuThemeScope.maybeOf(context)?.mode ?? ThemeMode.system) {
        ThemeMode.light => 'light',
        ThemeMode.dark => 'dark',
        ThemeMode.system => 'system',
      };

  Future<void> _changeThemeMode(String value) async {
    final mode = switch (value) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };
    // 先改界面：选完就应该立刻看到效果，不等存盘往返。
    PupuThemeScope.maybeOf(context)?.onMode(mode);
    try {
      await _harness.setUiPref('themeMode', value);
    } catch (_) {
      // 存不下不回滚：外观是看着舒服的选择，当场回弹反而更迷惑。告知即可，
      // 下次启动会回到上一次真正存下来的值。
      if (mounted) _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  Future<void> _loadSpaces() async {
    if (_spacesLoading) return;
    _spacesLoading = true;
    try {
      final items = await _harness.listSpaces();
      if (!mounted) return;
      // 每轮对话结束都会来查一次（Agent 可能在对话里装了空间），
      // 没变化就别 setState——侧栏整块重建会打断正在看的滚动位置。
      //
      // 指纹必须包含 pinned：置顶不改 id 也不改标题，只比这两样的话
      // 置顶会被当成“没变化”直接丢掉，右键点了像没反应。
      String fingerprint(List<CompanionSpace> list) => list
          .map((item) => '${item.id}\u0000${item.title}\u0000${item.pinned}\u0000${item.icon}\u0000${item.updated}')
          .join('|');
      if (fingerprint(items) == fingerprint(_spaces)) return;
      setState(() => _spaces = items);
      // 列表变了就把已经不在里面的 tab 摘掉，否则会留一个点开是空白的 tab。
      setState(_pruneSpaceTabs);
    } catch (_) {
      // 空间列表读不到时保持现状，不用一个错误条占掉侧栏。
    } finally {
      _spacesLoading = false;
    }
  }

  Future<void> _loadDisplaySettings() async {
    try {
      final info = await _desktop.invokeMapMethod<String, dynamic>(
        'getDisplaySettings',
      );
      if (!mounted || info == null) return;
      setState(() {
        _displayMode = info['mode'] == 'island' ? 'island' : 'desktop';
        _readIslandGeometry(info);
      });
      _syncRegions();
      if (info['expanded'] == true && !_expanded) {
        // 状态先定，原生通知异步发：等它就绪才展开的话，用户会先看到岛、
        // 输完密钥才突然变大窗。历史在 harness 就绪后统一加载。
        setState(() {
          _expanded = true;
          _chat = true;
        });
        _syncRegions();
        unawaited(_native('setExpanded', true));
        // 这里也试一次：harness 可能已经就绪（只是显示设置读得晚），
        // 没有就等 _initializeHarness 那边再补。
        unawaited(_loadHistory());
      }
    } on MissingPluginException {
      /* Widget preview. */
    }
  }

  /// Reads the Dock icon choice from the native side. The value lives in UserDefaults — the same
  /// place the launch path reads it — so the switch and the app's own startup cannot disagree.
  Future<void> _loadDockIcon() async {
    try {
      final visible = await _desktop.invokeMethod<bool>('getDockIcon');
      if (!mounted || visible == null) return;
      setState(() => _dockIcon = visible);
    } on MissingPluginException {
      /* Widget preview runs without the Mac shell. */
    }
  }

  Future<void> _setDockIcon(bool visible) async {
    final previous = _dockIcon;
    setState(() => _dockIcon = visible);
    try {
      final applied = await _desktop.invokeMethod<bool>('setDockIcon', visible);
      if (!mounted) return;
      if (applied != null && applied != visible) {
        setState(() => _dockIcon = applied);
      }
    } on MissingPluginException {
      /* Widget preview. */
    } on PlatformException {
      // The native side refused, so the switch goes back to what is actually in effect.
      if (mounted) setState(() => _dockIcon = previous);
    }
  }

  /// X 的去处也存在 UserDefaults 里：原生在按 X 的那一刻就要知道该怎么办，
  /// 所以只能由那一侧读，这里只跟着它跑。
  Future<void> _loadCloseAction() async {
    try {
      final action = await _desktop.invokeMethod<String>('getCloseAction');
      if (!mounted || action == null) return;
      setState(() => _closeAction = action);
    } on MissingPluginException {
      /* Widget preview runs without the Mac shell. */
    }
  }

  Future<void> _setCloseAction(String action) async {
    final previous = _closeAction;
    setState(() => _closeAction = action);
    try {
      final applied = await _desktop.invokeMethod<String>(
        'setCloseAction',
        action,
      );
      if (!mounted) return;
      if (applied != null && applied != action) {
        setState(() => _closeAction = applied);
      }
    } on MissingPluginException {
      /* Widget preview. */
    } on PlatformException {
      if (mounted) setState(() => _closeAction = previous);
    }
  }

  /// 第一次按 X：问一句是收起还是关掉。答案交给原生执行，并记下来以后不再问。
  Future<void> _askCloseAction() async {
    if (_closeAsking) return;
    _closeAsking = true;
    final choice = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(tr("要收起，还是关掉？"), style: PupuType.label(context)),
        content: Text(
          tr("收起会回到灵动岛或桌面上的宠物，随时叫得回来；关闭只留一个 Dock 图标，点它就能再打开。选过之后不再问，设置里随时能改。"),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(tr("取消")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, 'collapse'),
            child: Text(tr("收起")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, 'close'),
            child: Text(tr("关闭")),
          ),
        ],
      ),
    );
    _closeAsking = false;
    if (!mounted) return;
    // 取消没有选，原生那边什么都不做、也不记，下次按 X 仍旧问。
    try {
      await _desktop.invokeMethod('resolveClose', choice ?? 'cancel');
    } on MissingPluginException {
      /* Widget preview. */
    }
    if (choice != null) setState(() => _closeAction = choice);
  }

  Future<void> _loadChannels() async {
    try {
      final value = await _harness.channelState();
      if (!mounted) return;
      setState(() => _channelStatus = value);
    } catch (_) {
      // 读不到就保持原状：不要在界面上编一个状态。
    }
    try {
      final remote = await _harness.remoteControl('status');
      if (!mounted) return;
      setState(() => _remoteOnline = remote['enabled'] == true);
    } catch (_) {
      // 同上：读不到就不改，侧栏宁可少报一个渠道，也不编一个。
    }
  }

  /// 侧栏那行的摘要：只列真的连上的渠道。
  String get _connectionSummary {
    final parts = <String>[];
    final list = _channelStatus?['channels'];
    if (list is List) {
      for (final item in list) {
        if (item is Map &&
            (item['channelId'] == 'wecom' || item['channelId'] == 'weixin') &&
            item['configured'] == true &&
            '${item['status']}' == 'online') {
          parts.add(item['channelId'] == 'weixin' ? tr('微信') : tr('企业微信'));
        }
      }
    }
    // 侧栏只写“网页”：连上来的可能是手机、平板或另一台电脑，
    // 写“手机”会让用 iPad 或笔电连的人觉得说的不是自己。
    if (_remoteOnline) parts.add(tr("网页"));
    return parts.isEmpty ? tr("未连接") : parts.join(' · ');
  }

  Future<void> _connectChannel(String botId, String secret) async {
    setState(() {
      _channelBusy = true;
      _channelError = null;
    });
    try {
      await _harness.channelConnect(botId: botId, secret: secret);
      await _loadChannels();
    } catch (error) {
      final message = '$error';
      if (mounted) {
        setState(() {
          _channelError =
              message.contains('SUBSCRIBE') || message.contains('TIMEOUT')
              ? tr("没能连上企业微信，检查 BotID 和 Secret 是否正确。")
              : tr("连接失败，稍后再试。");
        });
      }
      rethrow;
    } finally {
      if (mounted) setState(() => _channelBusy = false);
    }
  }

  Future<void> _disconnectChannel(bool forget) async {
    setState(() {
      _channelBusy = true;
      _channelError = null;
    });
    try {
      await _harness.channelDisconnect(forget: forget);
      await _loadChannels();
    } catch (_) {
      if (mounted) setState(() => _channelError = tr("连接失败，稍后再试。"));
    } finally {
      if (mounted) setState(() => _channelBusy = false);
    }
  }

  Future<void> _changeDisplayMode(String mode) async {
    if (mode == _displayMode) return;
    await _cancelVoice();
    if (_expanded) await _setExpanded(false);
    try {
      final info = await _desktop.invokeMapMethod<String, dynamic>(
        'setDisplayMode',
        mode,
      );
      if (!mounted) return;
      setState(() {
        _displayMode = mode;
        _readIslandGeometry(info ?? {});
        _desktopClip = null;
        _dockSide = null;
      });
      _syncRegions();
    } on MissingPluginException {
      if (mounted) setState(() => _displayMode = mode);
    } on PlatformException {
      _toast(tr("显示模式未能切换，请重试。"));
    }
  }

  Future<void> _loadVoiceSettings() async {
    try {
      final data = await _desktop.invokeMapMethod<String, dynamic>(
        'getVoiceSettings',
      );
      if (mounted && data != null) {
        setState(() {
          _voiceShortcut = data['shortcut'] as String? ?? 'control';
          _longPressVoice = data['longPress'] as bool? ?? true;
        });
      }
    } on MissingPluginException {
      /* Local preview. */
    }
  }

  Future<void> _saveVoiceSettings({String? shortcut, bool? longPress}) async {
    final nextShortcut = shortcut ?? _voiceShortcut;
    final nextLongPress = longPress ?? _longPressVoice;
    await _cancelVoice();
    try {
      await _native('setVoiceSettings', {
        'shortcut': nextShortcut,
        'longPress': nextLongPress,
      });
      if (mounted) {
        setState(() {
          _voiceShortcut = nextShortcut;
          _longPressVoice = nextLongPress;
        });
      }
    } on PlatformException {
      _toast(tr("设置没能保存，请重试。"));
    }
  }

  /// 把队头那条发出去，连同它排队时带的附件。
  ///
  /// 出队和取附件必须是同一个动作：先 removeAt 再另去读 _pendingAttachments，
  /// 那份早就不是它的了（排队时就交出去了）。
  Future<void> _sendQueuedHead() async {
    if (_queued.isEmpty) return;
    final head = _queued.removeAt(0);
    await _send(head.text, true, head.attachments, head.plan, head.think);
  }

  /// 点开看大图。做成就地一个弹层，不另开窗口也不写临时文件。
  void _openImage(Uint8List bytes) {
    if (!mounted) return;
    showDialog<void>(
      context: context,
      barrierColor: const Color(0xCC000000),
      builder: (context) => GestureDetector(
        onTap: () => Navigator.of(context).pop(),
        child: Center(
          child: InteractiveViewer(
            maxScale: 4,
            child: Image.memory(bytes, fit: BoxFit.contain),
          ),
        ),
      ),
    );
  }

  /// 消息里的链接：外部的走浏览器，`pupu://` 的交给我们自己。
  ///
  /// 应用内动作走链接而不是另造一种消息类型，是因为 Markdown 链接本来就存在、
  /// 本来就可点。多一种消息结构就多一处渲染和一处历史兼容。
  Future<void> _openPupuLink(String url) async {
    if (isInAppLink(url)) {
      final uri = Uri.parse(url);
      if (uri.host == 'model-setup') await _openModelSetupForm();
      return;
    }
    await _native('openExternalLink', url);
  }

  Future<void> _openModelSetupForm() async {
    // 和切换模型同一条规矩：干活的时候不能换大脑。
    if (_working) {
      _toast(tr("正在工作，等这一轮结束再换模型。"));
      return;
    }
    final connected = await ModelSetupDialog.show(context, _harness);
    if (!mounted || connected != true) return;
    unawaited(_loadChannels());
    _toast(tr("已经连上并切换到新的模型了。"));
    await _loadHistory(loadMessages: false);
  }

  void _toast(String text, {SnackBarAction? action}) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.clearSnackBars();
    messenger.showSnackBar(
      SnackBar(
        content: Text(text),
        duration: Duration(seconds: action != null || text.length > 36 ? 6 : 4),
        persist: false,
        width: (MediaQuery.sizeOf(context).width - 32).clamp(1.0, 420.0),
        showCloseIcon: action == null,
        action: action,
      ),
    );
  }

  Future<void> _startVoice() async {
    if (_harness.sensitiveInput || _viewingTask || _historyLoading || _busy) {
      _toast(tr("请先回到普通聊天再使用语音。"));
      return;
    }
    if (_voiceListening) return;
    final revision = ++_voiceRevision;
    if (_settings) setState(() => _settings = false);
    if (_conversation != null) {
      _detailFromSettings = false;
      await _closeOrReturn(stopVoice: false);
    }
    if (!_expanded) await _setChat(true);
    if (!mounted || revision != _voiceRevision) return;
    await _focusInput();
    if (!mounted || revision != _voiceRevision) return;
    final selection = _input.selection;
    final start = selection.isValid ? selection.start : _input.text.length;
    final end = selection.isValid ? selection.end : _input.text.length;
    _voicePrefix = _input.text.substring(0, start);
    _voiceSuffix = _input.text.substring(end);
    _voiceSession = revision;
    setState(() => _voiceListening = true);
    try {
      final started = await _desktop.invokeMethod<bool>(
        'startSpeechInput',
        revision,
      );
      if (!mounted || revision != _voiceRevision) return;
      if (started != true) {
        setState(() => _voiceListening = false);
        _voiceSession = null;
        _toast(tr("语音输入未启动，请检查麦克风和语音识别权限。"));
      }
    } on MissingPluginException {
      if (mounted) setState(() => _voiceListening = false);
    } on PlatformException catch (error) {
      if (!mounted || revision != _voiceRevision) return;
      setState(() => _voiceListening = false);
      _voiceSession = null;
      _toast(error.message ?? tr("语音暂时不可用，请检查系统权限。"));
    }
  }

  Future<void> _endVoice() async {
    ++_voiceRevision;
    if (mounted) setState(() => _voiceListening = false);
    await _native('stopSpeechInput');
  }

  Future<void> _cancelVoice() async {
    ++_voiceRevision;
    _voiceSession = null;
    if (mounted) setState(() => _voiceListening = false);
    await _native('cancelSpeechInput');
  }

  Future<void> _openSettings({String? section}) async {
    final navigation = ++_settingsNavigation;
    unawaited(_cancelVoice());
    if (_conversation != null && _harness.sensitiveInput) {
      await _closeOrReturn();
    }
    if (!_expanded) await _setChat(true, focus: false);
    if (!mounted) return;
    setState(() {
      if (_abilityView) {
        _abilityView = false;
        _returnToAbility = true;
      }
      _settings = true;
      _settingsSection = section;
    });
    _inputFocus.unfocus();
    await Future.wait([
      _loadFolders(),
      _loadCommandTrust(),
      _loadOperationTrust(),
      _loadChannels(),
    ]);
    if (!mounted ||
        !_settings ||
        navigation != _settingsNavigation ||
        section == null) {
      return;
    }
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || !_settings || navigation != _settingsNavigation) return;
    final anchor = switch (section) {
      'files' => _folderSettingsKey,
      'commands' => _commandSettingsKey,
      'connection' => _connectionSettingsKey,
      _ => _operationSettingsKey,
    };
    final target = anchor.currentContext;
    if (target != null && target.mounted) {
      await Scrollable.ensureVisible(
        target,
        alignment: 0,
        duration: const Duration(milliseconds: 180),
      );
    }
  }

  Future<void> _loadCommandTrust() async {
    try {
      final value = await const MethodChannel('pupu/data')
          .invokeListMethod<String>('getCommandTrustedFolders');
      if (mounted) setState(() => _commandTrustedFolders = value ?? []);
    } on MissingPluginException {
      /* Preview has no native permissions. */
    } on PlatformException {
      if (mounted) _toast(tr("暂时无法读取命令授权。"));
    }
  }

  Future<void> _loadOperationTrust() async {
    try {
      final value = await const MethodChannel('pupu/data')
          .invokeListMethod<dynamic>('operationTrust', {'action': 'list'});
      if (mounted) {
        setState(
          () => _trustedOperations = (value ?? [])
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList(),
        );
      }
    } on MissingPluginException {
      /* Preview has no native permissions. */
    } on PlatformException {
      if (mounted) _toast(tr("暂时无法读取操作授权。"));
    }
  }

  Future<void> _revokeOperationTrust(String id) async {
    try {
      await const MethodChannel('pupu/data')
          .invokeMethod<void>('operationTrust', {'action': 'revoke', 'id': id});
      await _loadOperationTrust();
    } on PlatformException {
      if (mounted) _toast(tr("操作授权更新失败，请重试。"));
    }
  }

  Future<void> _revokeCommandTrust(String path) async {
    try {
      await const MethodChannel('pupu/data')
          .invokeMethod<void>('revokeCommandTrust', path);
      unawaited(_loadCommandTrust());
    } on PlatformException {
      if (mounted) _toast(tr("命令授权更新失败，请重试。"));
    }
  }

  Future<void> _loadFolders() async {
    if (_foldersBusy) return;
    setState(() {
      _foldersBusy = true;
      _foldersError = null;
    });
    try {
      final roots = await _harness.listFolders();
      if (mounted) setState(() => _folders = roots);
    } catch (_) {
      if (mounted) setState(() => _foldersError = tr("暂时无法读取授权，请重试。"));
    } finally {
      if (mounted) setState(() => _foldersBusy = false);
    }
  }

  Future<void> _changeFolders({String? remove}) async {
    if (_foldersBusy || _busy || _harness.backgroundBusy) {
      _toast(tr("请等当前任务完成后再设置。"));
      return;
    }
    setState(() {
      _foldersBusy = true;
      _foldersError = null;
    });
    try {
      final roots = remove == null
          ? await _harness.addFolders()
          : await _harness.removeFolder(remove);
      if (mounted && roots != null) setState(() => _folders = roots);
      unawaited(_loadCommandTrust());
    } catch (_) {
      // Native authorization may already have changed before the harness failed.
      // Always refresh from macOS instead of displaying a stale permission list.
      try {
        final roots = await _harness.listFolders();
        if (mounted) setState(() => _folders = roots);
      } catch (_) {}
      if (mounted) {
        setState(() => _foldersError = tr("授权更新未完成，请重试；如仍失败，请重启 Pupu。"));
      }
    } finally {
      if (mounted) setState(() => _foldersBusy = false);
    }
  }

  void _settingsAction(String text) {
    // 两个词都认：改名前用户习惯说「手机远程连接」，改名后说「网页连接」。
    // 已经形成习惯的叫法不能因为文案改了就不管用。
    if (text == '能力中心' || text == '手机远程连接' || text == '网页连接') {
      _openAbilityCenter(
        connection: text == '手机远程连接' || text == '网页连接',
      );
      return;
    }
    if (_working) {
      _toast(tr("请等当前任务完成后再设置。"));
      return;
    }
    setState(() {
      _settings = false;
      _returnToAbility = false;
      _detailFromSettings = true;
    });
    unawaited(_send(text));
  }

  /// 启动后把分身选的模型接回来。
  ///
  /// 选择本身存在偏好文件里，会活过重启；那把密钥没有——它在钥匙串里，只能现取。
  /// 不补这一步，重启后设置看着没变、实际已经退回主模型了。
  Future<void> _restoreHelperProfile() async {
    try {
      final prefs = await _harness.uiPrefs();
      final wanted = (prefs['helperProfileId'] as String?)?.trim() ?? '';
      if (wanted.isEmpty) return;
      final state = await _harness.modelProfiles();
      final profiles = state['profiles'];
      if (profiles is! List) return;
      for (final item in profiles) {
        if (item is! Map || (item['id'] as String? ?? '') != wanted) continue;
        final account = item['account'] as String?;
        if (account == null || account.isEmpty) return;
        final key = await _harness.keyFor(account);
        if (key == null || key.isEmpty) return;
        await _harness.setHelperProfile(profileId: wanted, key: key);
        return;
      }
    } catch (_) {
      // 拿不到就让它跟主对话一样，不影响启动。
    }
  }

  Future<void> _initializeHarness() async {
    await _harness.initialize();
    if (mounted) await _native('notificationHandlerReady');
    // 分身的密钥只存在后端内存里，重启就没了。不补这一次，设置里写着「默认」
    // 而分身实际用主模型——又一次「设了没生效」。
    unawaited(_restoreHelperProfile());
    // harness 就绪后补一次完整加载：开局那次只拿列表不拿消息（见 initState），
    // 所以恢复出来的大窗要在这里才能拿到历史。
    if (mounted && _expanded) {
      try {
        await _loadHistory();
      } catch (_) {
        // 失败就让下一轮活动/刷新重试。
      }
    }
    if (mounted && !_busy && _lastMessage == null) {
      setState(() => _reply = _harness.initialReply);
    }
  }

  void _syncRegions() {
    _native('setRegions', {
      'chat': _chat,
      'petBounds': {
        'x': _petLeft + 18 * _petScale,
        'y': _petTop + 26 * _petScale,
        'w': 164 * _petScale,
        'h': 138 * _petScale,
      },
      'regions': [
        {
          'x': _petLeft + 19 * _petScale,
          'y': _petTop + 18 * _petScale,
          'w': 162 * _petScale,
          'h': 145 * _petScale,
          'ellipse': true,
        },
        if (_chat)
          {'x': 16.0, 'y': 16.0, 'w': 348.0, 'h': 332.0, 'ellipse': false},
      ],
    });
  }

  Future<void> _setChat(bool open, {bool focus = true}) async {
    // 收卡片是「用户明确要求」：即使 Dart 侧已经认为是关的，也得把
    // closeChat 发下去，否则原生窗口会留下来变成一张无主的卡片。
    if (_openingChat || (open == _chat && open)) {
      return;
    }
    if (open) {
      _openingChat = true;
      await _native('prepareChat');
      if (!mounted) {
        return;
      }
      _openingChat = false;
    }
    setState(() {
      _chat = open;
      if (_mood == PupuMood.sleep) {
        _mood = PupuMood.idle;
      }
    });
    if (!open) {
      FocusManager.instance.primaryFocus?.unfocus();
    }
    _syncRegions();
    if (open && focus) {
      _focusInput();
    }
  }

  bool _canOpenDream(String id) =>
      !_working && !_openingChat && !_historyLoading && !_viewingTask &&
      !_settings && !_taskView && !_memoryView && !_abilityView &&
      _notice == null && _conversation == null && _previewSession == null &&
      !_voiceListening && !_harness.sensitiveInput &&
      _input.text.isEmpty && _quotes.isEmpty && _pendingAttachments.isEmpty &&
      _queued.isEmpty && (!_chat || _activeSessionId == null || _activeSessionId == id);

  Future<void> _openDream(String id) async {
    final session = _sessions.where((s) => s.id == id).firstOrNull;
    if (session == null) {
      await _loadHistory(loadMessages: false);
      if (!mounted || !_canOpenDream(id) || _pendingDream != id) return;
    }
    final target = session ?? _sessions.where((s) => s.id == id).firstOrNull;
    if (target == null || !target.isDefault || target.kind == 'task') return;
    await _selectSession(target);
    if (!mounted || _pendingDream != null || _selectedSession != id) return;
    if (!_expanded && !_chat) {
      if (!_island) await _native('showNotice');
      if (mounted) await _setChat(true, focus: false);
    }
  }

  void _togglePetChat() {
    final dream = _pendingDream;
    if (!_chat && dream != null && _canOpenDream(dream)) {
      unawaited(_openDream(dream));
    } else {
      unawaited(_setChat(!_chat));
    }
  }

  Future<void> _revealNotice() async {
    await _native('showNotice');
    if (mounted) await _setChat(true, focus: false);
  }

  /// 窗口拿到焦点：把当前这段会话标成看过，再重算角标。
  Future<void> _markCurrentSeen() async {
    final id = _selectedSession;
    if (id != null && id != _pendingDream && !_viewingTask && !_island) {
      try {
        await _harness.markSessionRead(id);
      } catch (_) {
        // 标不上就下一次再来，不影响重算。
      }
    }
    await _refreshUnread();
  }

  /// 重算 Dock 上的未读数字。数字只有一个来源：后端算出的「有未读的会话」条数。
  /// 不在这里自己累加，也不按回复条数算——一个任务里来回几十轮，也只算一件事。
  Future<void> _refreshUnread() async {
    if (!mounted) return;
    int total;
    try {
      total = await _harness.unreadTotal();
    } catch (_) {
      // 后端没起来（启动中、崩溃重拉）时不要清掉已显示的红点，也不要乱报。
      return;
    }
    if (!mounted) return;
    final was = _unreadCount;
    if (total == was) return;
    setState(() => _unreadCount = total);
    // 0 就是清掉。数字按会话算，不可能很多，不再用 99+ 这种盖住真实值的写法。
    unawaited(_native('setDockBadge', total <= 0 ? null : '$total'));
    // 只在变多的时候提醒：变少是你自己看过了。
    if (total > was) unawaited(_notifyNewUnread());
  }

  /// 哪些会话刚变成未读，就发一条系统通知。
  ///
  /// 判断“要不要发”只看两件事：开关开着，且不是当前正在看的那个会话。
  /// 正在看的时候人就在那里，再弹一条只是噪音。
  Future<void> _notifyNewUnread() async {
    if (!_notificationsEnabled) return;
    List<CompanionSession> unread;
    try {
      final catalog = await _harness.listSessions();
      // 任务会话不发通知：它是只读的执行记录，侧栏都不展示，点进去
      // 只能看到一个“请从左侧选择对话”的页面。任务的结果走通知卡片那条路。
      unread = catalog.sessions
          .where((s) => s.unread > 0 && s.kind != 'task')
          .toList();
    } catch (_) {
      return;
    }
    final ids = unread.map((s) => s.id).toSet();
    for (final session in unread) {
      if (_pendingDream == session.id || _notifiedSessions.contains(session.id)) continue;
      // 人正在看这个会话、而且窗口在前台，才不提醒。窗口在后台就该提醒，
      // 哪怕它正是当前打开的那个会话——人不在看。
      if (session.id == _activeSessionId && _chat && _appActive) continue;
      unawaited(_native('showNotification', {
        'title': session.title.isEmpty ? 'pupu' : session.title,
        'body': tr('有新回复'),
        'sessionId': session.id,
      }));
    }
    _notifiedSessions = ids;
  }

  /// 点通知后打开对应会话。
  ///
  /// 列表里找不到时现拉一次：应用刚起来就点通知的话，会话列表可能还没到。
  Future<void> _openSessionById(String id) async {
    final local = _sessions.where((s) => s.id == id).toList();
    if (local.isNotEmpty) {
      // 任务会话是只读的执行记录，不该成为通知的目的地。旧通知里还带着
      // 这样的 id，点开只会看到“请从左侧选择对话”的空页；直接当没这回事。
      if (local.first.kind == 'task') return;
      await _selectSession(local.first);
      return;
    }
    try {
      final catalog = await _harness.listSessions();
      final remote = catalog.sessions.where((s) => s.id == id).toList();
      if (remote.isNotEmpty && remote.first.kind != 'task') {
        await _selectSession(remote.first);
      }
    } catch (_) {
      /* 打开失败就什么都不做，总比弹一个错误框强。 */
    }
  }

  void _dismissNotice() {
    final notice = _notice;
    if (notice == null) return;
    setState(() => _notices.removeFirst());
    unawaited(_harness.acknowledgeNotice(notice.id));
  }

  Future<void> _focusInput() async {
    if (!_chat ||
        _settings ||
        _viewingTask ||
        _historyLoading ||
        _previewSession != null) {
      return;
    }
    await _native('focusChat');
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || !_chat || _settings || _viewingTask || _historyLoading) {
      return;
    }
    _inputFocus.requestFocus();
    await WidgetsBinding.instance.endOfFrame;
    if (mounted && _chat && _inputFocus.hasFocus) {
      // TextInput.show is a framework-internal message. It is sent deliberately
      // after native activation so the field gets a client, but a Flutter change
      // must not be able to throw into the focus path.
      try {
        await SystemChannels.textInput.invokeMethod<void>('TextInput.show');
      } catch (_) {
        /* Focus is already granted; the platform attaches its own client. */
      }
    }
  }

  // Recently sent messages, recalled with ↑/↓ in the composer. Only the tail is kept —
  // this is a convenience, not a scrollable log.
  List<String> _historyFeed = [];
  int _historyIndex = -1;
  String _historyDraft = '';
  bool _applyingHistory = false;
  static const int _historyLimit = 10;

  /// The generic companion word is decoration, not status, so it is dropped from the header;
  /// a real state reported by the harness still shows.
  String get _headerLabel =>
      _harness.label == tr('陪着你') ? '' : tr(_harness.label);

  List<String> _recentSent() {
    final sent = <String>[];
    for (final message in _thread) {
      if (message.role != 'user') continue;
      final text = message.text.trim();
      if (text.isNotEmpty) sent.add(text);
    }
    return sent.length <= _historyLimit
        ? sent
        : sent.sublist(sent.length - _historyLimit);
  }

  /// Starts browsing only from an empty composer, so moving the caret inside a real draft
  /// still works; once browsing, ↑/↓ step through the entries until the user types.
  bool _recallHistory(bool up) {
    if (_historyIndex < 0) {
      if (!up || _input.text.trim().isNotEmpty) return false;
      final selection = _input.selection;
      final atStart =
          !selection.isValid ||
          (selection.isCollapsed && selection.baseOffset == 0);
      if (!atStart) return false;
      final sent = _recentSent();
      if (sent.isEmpty) return false;
      _historyFeed = sent;
      _historyDraft = _input.text;
      _historyIndex = sent.length - 1;
    } else {
      final next = up ? _historyIndex - 1 : _historyIndex + 1;
      if (next < 0) return true;
      if (next >= _historyFeed.length) {
        _historyIndex = -1;
        _applyHistory(_historyDraft);
        return true;
      }
      _historyIndex = next;
    }
    _applyHistory(_historyFeed[_historyIndex]);
    return true;
  }

  /// Ends history browsing. Every programmatic change to the composer goes through
  /// _writeComposer/_clearComposer, because onChanged only fires for real typing: after a send
  /// or a session switch nothing else would notice, and up/down would read another session's
  /// messages. One place to get right beats a reset scattered over every call site.
  void _endHistoryBrowsing() {
    _historyIndex = -1;
    _historyFeed = [];
    _historyDraft = '';
  }

  void _writeComposer(String text, {int? caret}) {
    _endHistoryBrowsing();
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: caret ?? text.length),
    );
  }

  /// 解出本地图片的字节，解不出就返回 null——图就不当地缓存带下去，
  /// 由组件按 id 去后端取。一张图解不开，不该把整条消息挡住。
  Uint8List? _tryDecode(String base64) {
    try {
      return base64Decode(base64);
    } catch (_) {
      return null;
    }
  }

  void _clearComposer() {
    _endHistoryBrowsing();
    _input.clear();
    if (_quotes.isNotEmpty) _quotes.clear();
    // 注意：不要在这里清 _planMode。清空输入框也是发送流程的一部分，
    // 先清就会把这一句话的计划标记吃掉；计划由 _send 自己收尾。
  }

  /// 输入框里的模式块（#计划 / #三思）。
  ///
  /// 它不挂在框外，也不当成正文文字：它就是这句话的「说法」，和要打的字同处一行，
  /// 光标就在它后面。点一下取消——取消一个标记不该得去找一个小叉。
  Widget _modeToken(
    BuildContext context, {
    required String label,
    required String cancelHint,
    required VoidCallback onCancel,
  }) {
    final colors = PupuColors.of(context);
    return Padding(
      padding: const EdgeInsets.only(left: 2, right: 6),
      child: Tooltip(
        message: cancelHint,
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onCancel,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: colors.hover,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                PupuIcon(_modeSymbol(label), size: 12, color: colors.secondary),
                const SizedBox(width: 4),
                Text(
                  '#${tr(label)}',
                  style: PupuType.caption(context).copyWith(
                    color: colors.secondary,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  PupuSymbol _modeSymbol(String label) =>
      label == '三思' ? PupuSymbol.spark : PupuSymbol.list;

  /// 聊天记录里那枚「这句话是用什么方式问的」标签。
  /// 不回看标签的话，计划和三思这两种轮在记录里和普通提问完全一样。
  Widget _reasoningBlock(BuildContext context, String text) {
    final colors = PupuColors.of(context);
    // 收着的时候只占一行：它不该在读者面前晃得像一段回答。
    // 用 ExpansionTile 而不是自己管开合状态：一条回复一个，历史里可能有几十个，
    // 自己记就得再维护一张按消息 id 的表，而 Flutter 自己已经记了。
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.border),
      ),
      child: Theme(
        // 去掉 ExpansionTile 默认那两条上下分割线，不然在卡片里很脏。
        data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
        child: ExpansionTile(
          tilePadding: const EdgeInsets.symmetric(horizontal: 10),
          childrenPadding: const EdgeInsets.fromLTRB(10, 0, 10, 10),
          expandedCrossAxisAlignment: CrossAxisAlignment.start,
          dense: true,
          title: Text(
            tr('思考过程'),
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w500,
              color: colors.muted,
            ),
          ),
          children: [
            // 思考内容可能很长（工具调用多的时候尤其），不封顶的话
            // 展开一次就把整个对话撑开几屏，想翻到下面的回答得滚很久。
            // 限高 + 内部滚动：想看能看全，不想看不用为它付代价。
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 320),
              child: SingleChildScrollView(
                // 宽度要撑满：横向滚动容器里的子元素默认按内容宽度排，
                // 文字少的时候就会缩成一列停在左边（或居中），右边留一大片空。
                child: SizedBox(
                  width: double.infinity,
                  child: SelectableText(
                    text,
                    textAlign: TextAlign.left,
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.5,
                      color: colors.secondary,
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

  Widget _modeBadge(BuildContext context, String mode) {
    final colors = PupuColors.of(context);
    final label = mode == 'think' ? '三思' : '计划';
    return Container(
      // 测试要能分开「刚摘下输入框里那枚 token」和「气泡上留下的这一枚」，
      // 两者文案一模一样，只能靠 key 区分。
      key: ValueKey('mode-badge-$mode'),
      margin: const EdgeInsets.only(bottom: 5),
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        color: colors.hover,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          PupuIcon(_modeSymbol(label), size: 11, color: colors.secondary),
          const SizedBox(width: 4),
          Text(
            '#${tr(label)}',
            style: PupuType.caption(context)
                .copyWith(color: colors.secondary, fontWeight: FontWeight.w500),
          ),
        ],
      ),
    );
  }

  /// 三思的状态行：第几轮、这一轮跑了多久。草稿内容一个字都不出现。
  /// 分身那行：派出去了几个、各自在干什么。
  ///
  /// 跟三思同一种东西——让用户看得见有人在替他干活。区别是这里不报时间，
  /// 只报「几个、在做什么」：分身快慢取决于要翻多少东西，给个秒数反而像在催。
  Widget _helperRow(List<String> tasks) {
    final colors = PupuColors.of(context);
    final shown = tasks.map((item) => item.trim()).where((item) => item.isNotEmpty).toList();
    if (shown.isEmpty) return const SizedBox.shrink();
    final head = shown.length == 1
        ? tr("分身 1 个 · 正在{0}", [shown.first])
        : tr("分身 {0} 个 · {1}", ['${shown.length}', shown.join('、')]);
    return Padding(
      padding: const EdgeInsets.only(bottom: 26),
      child: Row(
        children: [
          PupuIcon(PupuSymbol.spark, size: 13, color: colors.muted),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              head,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: PupuType.caption(context).copyWith(color: colors.muted),
            ),
          ),
        ],
      ),
    );
  }

  Widget _thinkStatusRow(CompanionThinkRound step) {
    final colors = PupuColors.of(context);
    final seconds = step.phase == 'done'
        ? (step.seconds ?? 0)
        : DateTime.now()
              .difference(_thinkStartedAt ?? DateTime.now())
              .inSeconds;
    final text = step.phase == 'done'
        ? tr("第 {0} 轮用了 {1} 秒", ['${step.round}', '$seconds'])
        : tr("第 {0}/{1} 轮思考中 · {2} 秒", [
            '${step.round}',
            '${step.total}',
            '$seconds',
          ]);
    return Padding(
      padding: const EdgeInsets.only(bottom: 26),
      child: Row(
        children: [
          PupuIcon(PupuSymbol.spark, size: 13, color: colors.muted),
          const SizedBox(width: 6),
          Text(
            text,
            style: PupuType.caption(context).copyWith(color: colors.muted),
          ),
        ],
      ),
    );
  }

  String _singleLine(String text, int max) {
    final flat = text.replaceAll(RegExp(r'\s+'), ' ').trim();
    return flat.length <= max ? flat : '${flat.substring(0, max)}…';
  }

  void _addQuote(String text) {
    final quote = text.trim();
    if (quote.isEmpty) return;
    // The quote is only a pointer back into the conversation, so it is capped
    // rather than allowed to swallow the whole composer budget.
    const maxQuote = 1200;
    final capped = quote.length > maxQuote
        ? '${quote.substring(0, maxQuote)}…'
        : quote;
    setState(() {
      if (!_quotes.any((staged) => staged.text == capped)) {
        _quotes.add(_Quote(capped));
      }
    });
    _inputFocus.requestFocus();
  }

  /// Block-quotes everything staged, so the model can tell the quoted text
  /// apart from whatever the user typed this time.
  String _composeWithQuotes(String text) {
    if (_quotes.isEmpty) return text;
    final quoted = _quotes
        .map(
          (quote) => quote.text.split('\n').map((line) => '> $line').join('\n'),
        )
        .join('\n>\n');
    return text.isEmpty ? quoted : '$quoted\n\n$text';
  }

  void _applyHistory(String text) {
    // Deliberately not routed through _writeComposer: this IS the browsing state.
    _applyingHistory = true;
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    _applyingHistory = false;
  }

  KeyEventResult _handleInputKey(FocusNode node, KeyEvent event) {
    // ⌘V: the pasteboard is checked for files and images, which the field's own paste cannot
    // deliver — Finder puts a file URL there, not text. Text is still pasted by hand below, so an
    // ordinary copy behaves exactly as before and nothing is swallowed by intercepting the key.
    if (event.logicalKey == LogicalKeyboardKey.keyV &&
        event is KeyDownEvent &&
        HardwareKeyboard.instance.isMetaPressed &&
        !HardwareKeyboard.instance.isControlPressed &&
        !HardwareKeyboard.instance.isAltPressed) {
      unawaited(_pasteIntoComposer());
      return KeyEventResult.handled;
    }
    if (event is KeyDownEvent &&
        (event.logicalKey == LogicalKeyboardKey.arrowUp ||
            event.logicalKey == LogicalKeyboardKey.arrowDown)) {
      if (_recallHistory(event.logicalKey == LogicalKeyboardKey.arrowUp)) {
        return KeyEventResult.handled;
      }
    }
    if (event.logicalKey != LogicalKeyboardKey.enter &&
        event.logicalKey != LogicalKeyboardKey.numpadEnter) {
      return KeyEventResult.ignored;
    }
    final keyboard = HardwareKeyboard.instance;
    // ⌘+Enter steers the running turn instead of queueing behind it — offered only
    // where steering can actually work.
    if (keyboard.isMetaPressed &&
        !keyboard.isShiftPressed &&
        !keyboard.isControlPressed &&
        !keyboard.isAltPressed &&
        event is KeyDownEvent &&
        _input.value.composing.isCollapsed &&
        _canSteer) {
      unawaited(_steerFromInput());
      return KeyEventResult.handled;
    }
    if (!keyboard.isShiftPressed ||
        keyboard.isControlPressed ||
        keyboard.isAltPressed ||
        keyboard.isMetaPressed) {
      return KeyEventResult.ignored;
    }
    // Let the input method finish selecting a candidate before handling editing.
    if (!_input.value.composing.isCollapsed) return KeyEventResult.ignored;
    if (event is KeyDownEvent && !_harness.sensitiveInput) {
      final value = _input.value;
      final selection = value.selection.isValid
          ? value.selection
          : TextSelection.collapsed(offset: value.text.length);
      final text = value.text.replaceRange(
        selection.start,
        selection.end,
        '\n',
      );
      if (text.characters.length <= 4096) {
        unawaited(_cancelVoice());
        _writeComposer(text, caret: selection.start + 1);
      }
    }
    return KeyEventResult.handled;
  }

  Future<void> _closeOrReturn({bool stopVoice = true}) async {
    if (stopVoice) unawaited(_cancelVoice());
    if (_returnToAbility) {
      setState(() {
        _returnToAbility = false;
        _settings = false;
        _memoryView = false;
        _taskView = false;
        _abilityView = true;
        _detailTitle = tr("能力中心");
      });
      return;
    }
    if (_abilityView && _abilityFromSettings) {
      setState(() {
        _abilityView = false;
        _abilityFromSettings = false;
        _settings = true;
        _settingsSection = null;
        _conversation = null;
        _detailTitle = null;
      });
      return;
    }
    if (_settings) {
      setState(() => _settings = false);
      return;
    }
    if ((_taskView || _memoryView || _abilityView) && _conversation != null) {
      // These pages manage app data. Leaving them must never cancel a chat
      // turn, clear its draft, or call the model-detail exit path.
      final saved = _conversation!;
      ++_viewRevision;
      setState(() {
        _reply = saved.reply;
        _lastMessage = saved.message;
        _conversation = null;
        _returnToAbility = false;
        _abilityFromSettings = false;
        _detailTitle = null;
        _taskView = false;
        _memoryView = false;
        _abilityView = false;
        _detailFromSettings = false;
      });
      return;
    }
    if (_notice != null) {
      _dismissNotice();
      return;
    }
    if (_conversation == null) {
      if (_expanded) {
        await _setExpanded(false);
        return;
      }
      await _setChat(false);
      return;
    }
    final saved = _conversation!;
    ++_viewRevision;
    ++_replyEpoch;
    // Returning to the chat cancels a running turn, so its queued messages come back —
    // together with the draft that was typed while waiting. Both are captured before
    // the snapshot below clears the box, and a draft is kept even when nothing was
    // queued. Folding the card or switching window mode never reaches this branch.
    final draft = _input.text.trim();
    final queued = _busy ? [..._queued] : <_QueuedMessage>[];
    if (_busy) _queued.clear();
    // 队伍退回输入框时，图得跟着回来。只拼文字的话，用户在等回复时贴的那张图
    // 会随着 clear() 一起消失：既没发出去，也没留在任何地方。
    final restoreAttachments = [for (final item in queued) ...item.attachments];
    final restoreText = [
      if (draft.isNotEmpty) draft,
      ...queued.map((item) => item.text),
    ].join('\n');
    if (_busy) await _harness.cancel();
    await _harness.leaveDetail();
    if (!mounted) return;
    setState(() {
      _reply = saved.reply;
      _lastMessage = saved.message;
      _conversation = null;
      _detailTitle = null;
      _taskView = false;
      _memoryView = false;
      _abilityView = false;
      _settings = _detailFromSettings;
      _detailFromSettings = false;
      _partial = '';
      _reasoningText = '';
      _reasoningOpen = false;
      // 换会话时缓冲里残留的几个字不能跟着进新对话。
      _pendingPartial.take();
      _busy = false;
      _mood = PupuMood.idle;
      _clearComposer();
      _pendingAttachments.addAll(
        restoreQueuedAttachments(restoreAttachments, into: _pendingAttachments),
      );
    });
    // Restored after the snapshot clear above, otherwise the draft and the queued text
    // would be wiped by the very state update that returns to the chat.
    if (restoreText.isNotEmpty) _writeComposer(restoreText);
    if (!_settings) unawaited(_focusInput());
  }

  /// Explicitly clears this session's attachment bytes. Deliberately separate from deleting the
  /// session: deleting only hides it and keeps the transcript (and the images) for undo. The
  /// dialog says both halves plainly — what is removed locally, and what is out of scope at the
  /// provider — so nobody reads a local clear as a remote deletion.
  /// ⌘V on the composer: attaches files or an image from the pasteboard, and pastes any text
  /// exactly as the field would have. Both can be present at once, so neither is skipped, and an
  /// ordinary text-only clipboard behaves just like the default paste.
  Future<void> _pasteIntoComposer() async {
    if (_viewingTask || _previewSession != null || _settings) return;
    // In a credential field the clipboard text must still reach it — that is what ⌘V means there —
    // but nothing may be read or staged from the pasteboard as an attachment. Intercepting the key
    // and then dropping the text left the field empty, which is worse than not intercepting at all.
    final sensitive = _harness.sensitiveInput;
    final attachments = sensitive
        ? const <CompanionAttachmentDraft>[]
        : await _harness.clipboardAttachments();
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text ?? '';
    if (!mounted) return;
    if (attachments.isNotEmpty) {
      // 不再弹 toast：输入框上方本来就有附件区，多一个浮层只是在报“你刚看到的那个东西”。
      setState(() => _pendingAttachments.addAll(attachments));
    }
    if (text.isEmpty) return;
    final value = _input.value;
    final selection = value.selection;
    final start = selection.isValid ? selection.start : value.text.length;
    final end = selection.isValid ? selection.end : value.text.length;
    _writeComposer(
      value.text.replaceRange(start, end, text),
      caret: start + text.length,
    );
  }

  /// Settings-side entry point for attachment management: it targets the conversation that is
  /// currently active. This is the one place the action lives in now that the list no longer
  /// carries a per-row button.
  void _clearActiveAttachments() {
    final match = _sessions.where((s) => s.id == _activeSessionId).toList();
    if (match.isEmpty) {
      _toast(tr("先打开一个会话，再来清理它的附件。"));
      return;
    }
    unawaited(_clearAttachments(match.first));
  }

  /// 设置页要按窗口里那条会话显示项目状态，所以这里也得能拿到它。
  CompanionSession? get _activeSession {
    for (final session in _sessions) {
      if (session.id == _activeSessionId) return session;
    }
    return null;
  }

  /// 升格或更新项目：只改索引里的一个标记，会话文件和历史都不动。
  /// 给某一条会话设（或改）项目身份。可以不先打开那一条——侧栏右键就直接能设。
  Future<void> _setProject(
    CompanionSession session, {
    required String root,
    required String brief,
    required String icon,
  }) async {
    try {
      await _harness.setProject(
        session.id,
        root: root,
        brief: brief,
        icon: icon,
      );
      await _loadHistory();
      // 不弹提示：设置页自己就会变成「当前项目」，多一条提示只会盖住侧栏底部
      // 那几秒——那几秒里点什么都不应。
    } catch (error) {
      if (!mounted) return;
      _toast(_projectError(error));
    }
  }

  /// 后端的拒绝码翻成人话。把 `Exception: DEFAULT_SESSION_NOT_PROJECT` 这么一长串
  /// 直接送给人看，等于什么都没说。
  String _projectError(Object error) {
    final raw = error.toString();
    if (raw.contains('DEFAULT_SESSION_NOT_PROJECT')) {
      return tr("主会话不参与项目：它负责派活，不接活。");
    }
    if (raw.contains('TASK_SESSION_READ_ONLY')) {
      return tr("任务会话只是记录，不能设成项目。");
    }
    if (raw.contains('PROJECT_ROOT_INVALID')) {
      return tr("目录要填完整的绝对路径。");
    }
    return tr("没能设置项目：{0}", [error]);
  }

  /// 置顶只改侧栏顺序，拉一次列表就够，不必重读消息。
  Future<void> _togglePinned(CompanionSession session) async {
    // 工作的时候置顶用不了：后端那条队列被这一轮占着，请求会排到它后面，
    // 界面上看起来就是点了没反应。先直说，不要让人猜。
    // 跟删除的交互保持一致：能做的就做，做不了就告诉原因。
    if (_working) {
      _toast(tr("正在工作，等这一轮结束再改置顶。"));
      return;
    }
    try {
      await _harness.setPinned(session.id, !session.pinned);
      await _loadHistory(loadMessages: false);
    } catch (error) {
      if (!mounted) return;
      _toast(tr("没能改置顶：{0}", [error]));
    }
  }

  Future<void> _clearProject(CompanionSession session) async {
    try {
      await _harness.clearProject(session.id);
      await _loadHistory();
    } catch (error) {
      if (!mounted) return;
      _toast(tr("没能取消项目：{0}", [error]));
    }
  }

  /// 弹图标 + 目录 + 职责，保存后落到指定会话上。
  Future<void> _editProject(
    CompanionSession session, {
    BuildContext? from,
  }) async {
    final result = await showDialog<(String, String, String)>(
      context: from ?? context,
      builder: (_) => ProjectDialog(
        title: tr("项目：{0}", [session.title]),
        root: session.projectRoot,
        brief: session.projectBrief,
        icon: session.projectIcon,
        onPick: _harness.pickFolder,
      ),
    );
    if (result == null) return;
    await _setProject(
      session,
      root: result.$1,
      brief: result.$2,
      icon: result.$3,
    );
  }

  /// 侧栏一行的右键菜单。项目、图片这些按会话做事的东西放这里：
  /// 紧跟操作对象，不用先把它打开再跑到设置页里找。
  Future<void> _showSessionMenu(CompanionSession session, Offset at) async {
    final isProject = session.kind == 'project';
    final choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromLTRB(at.dx, at.dy, at.dx, at.dy),
      items: [
        // 置顶只管位置：主会话、项目、任务会话都能钉，钉了也不改任何身份。
        PopupMenuItem(
          value: 'pin',
          child: Text(session.pinned ? tr("取消置顶") : tr("置顶")),
        ),
        const PopupMenuDivider(),
        // 主会话只负责派活，没有项目身份可设。
        if (!session.isDefault) ...[
          PopupMenuItem(
            value: 'project',
            child: Text(isProject ? tr("修改项目") : tr("把这个会话设为项目")),
          ),
          if (isProject)
            PopupMenuItem(value: 'unproject', child: Text(tr("取消项目"))),
          const PopupMenuDivider(),
        ],
        PopupMenuItem(value: 'attachments', child: Text(tr("清除本会话的图片"))),
      ],
    );
    if (!mounted || choice == null) return;
    switch (choice) {
      case 'pin':
        await _togglePinned(session);
      case 'project':
        await _editProject(session);
      case 'unproject':
        await _clearProject(session);
      case 'attachments':
        await _clearAttachments(session);
    }
  }

  Future<void> _clearAttachments(CompanionSession session) async {
    final confirmed =
        await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: Text(tr("清除本会话的图片")),
            content: Text(
              tr("这个会话里的图片会被清空，文字和聊天记录保留。本机没有备份，清除后无法恢复。已发给服务商的图片不在本次范围内。"),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: Text(tr("取消")),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: Text(tr("清除")),
              ),
            ],
          ),
        ) ??
        false;
    if (!confirmed || !mounted) return;
    try {
      final result = await _harness.clearAttachments(session.id);
      if (!mounted) return;
      final cleared = (result['cleared'] as num?)?.toInt() ?? 0;
      final partial = result['partial'] == true;
      // Report what actually happened. "已清除" on a session with nothing to clear was a claim the
      // result could not back up, and a partial clear has to say so rather than look complete.
      final message = cleared == 0
          ? tr("这个会话没有可清除的图片。")
          : partial
          ? tr("清除了 {0} 张图片，但有些内容读不出来，可能还有残留。", [cleared])
          : tr("已清除 {0} 张图片。", [cleared]);
      _toast(message);
    } catch (error) {
      if (!mounted) return;
      // The backend distinguishes busy / read-only / not-found, so the reason is shown as-is
      // instead of being flattened into one vague sentence.
      _toast(tr("没能清除：{0}", [error]));
    }
  }

  /// 用户点了卡片上的一项。
  ///
  /// 选完这张卡就失效，然后当成一条普通的用户消息发出去——复用 _send 而不是另起一条
  /// 通道，是因为对 harness 来说这本来就只是一句话，没必要给它开特例。
  /// 传给 _send 的是 `preset`，所以不消费用户正在写的草稿。
  void _chooseOption(CompanionMessage message, CompanionChoiceOption option) {
    if (_working) return;
    setState(() => _choicesMade[message.id] = option.label);
    unawaited(_send(option.label));
  }

  Future<void> _send([
    String? preset,
    bool fromQueue = false,
    List<CompanionAttachmentDraft>? queuedAttachments,
    bool? queuedPlan,
    bool? queuedThink,
  ]) async {
    // A stale shortcut callback must not open a detail page or replace a live
    // collaboration/background turn. Typed messages retain their queue path.
    if (preset != null && !fromQueue && _working) return;
    // 新一轮开始了，上一轮的清单到此为止。
    if (!fromQueue && _plan != null) setState(() => _plan = null);
    if (['我的能力', '你的能力', '能力中心'].contains((preset ?? _input.text).trim()) &&
        !_harness.sensitiveInput) {
      if (preset == null) _clearComposer();
      _openAbilityCenter();
      return;
    }
    unawaited(_cancelVoice());
    // A quick action carries its own text. It must not consume what the user is still composing
    // around their own message — not the text, not the caret, and not the staged attachments.
    final fromComposer = preset == null;
    final typed = (preset ?? _input.text).trim();
    if (['查看记忆', '我的记忆', '你记住了什么'].contains(typed) &&
        !_harness.sensitiveInput) {
      if (preset == null) _clearComposer();
      _openMemoryPage();
      return;
    }
    // Staged quotes belong to this message, not to the clipboard history: they are
    // folded in at send time and cleared with the composer.
    final text = fromComposer ? _composeWithQuotes(typed) : typed;
    // 用户没点卡片、直接打字了：那张卡不会再有人回答，就不要留在那里装得“还能点”。
    // 不给他记成“选了 X”——他没选，记了就是编。
    //
    // 不管这条是怎么发出去的都算：设置页点「设置模型」、快捷入口、定时任务，同样是他
    // 走开了。只认输入框的话，从设置页发一句话，几轮前的旧卡会重新变成可点的样子。
    for (final m in _thread) {
      if (m.choice != null && !_choicesMade.containsKey(m.id)) {
        _choicesMade[m.id] = '';
      }
    }
    // An image the configured model cannot read never enters a request. On its own it is not a
    // reason to send: that produced a turn carrying neither text nor an attachment — the composer
    // cleared, nothing arrived, and the only trace was an empty user message. When it is the only
    // thing staged the send is refused instead, and the reason goes on the chip it belongs to.
    final unsupportedImageIds = <String>{};
    if (fromComposer && !_harness.imageInputSupported) {
      for (final draft in _pendingAttachments) {
        if (draft.status == 'pending' && draft.mime.startsWith('image/')) {
          unsupportedImageIds.add(draft.id);
        }
      }
    }
    // Attachments alone are a valid send: text is not the only thing a turn can carry, and the
    // engine hands an image-only prompt to the SDK, which supplies its own placeholder block.
    final hasSendableAttachment =
        fromComposer &&
        _pendingAttachments.any(
          (draft) =>
              draft.status == 'pending' &&
              !unsupportedImageIds.contains(draft.id),
        );
    if (fromComposer &&
        typed.isEmpty &&
        !hasSendableAttachment &&
        unsupportedImageIds.isNotEmpty) {
      // Only these drafts: an image left out of a send that did carry text belongs to that send's
      // leftovers, not to a failure, and stays pending for a model that can read it.
      setState(() {
        for (final draft in _pendingAttachments) {
          if (!unsupportedImageIds.contains(draft.id)) continue;
          draft.status = 'failed';
          draft.reason = tr("当前模型不支持图片，这张图没有发送。");
        }
      });
      _toast(tr("当前模型不支持图片，补一句文字可以继续。"));
      return;
    }
    if ((typed.isEmpty && !hasSendableAttachment) ||
        _historyLoading ||
        _viewingTask ||
        (_previewSession != null && !fromQueue)) {
      return;
    }
    if (_busy) {
      // A message that arrives mid-turn is queued, not dropped: the user can keep
      // typing, and the queue is sent in order when this turn ends.
      // 排队中的消息不进消息流：它能被删、能改，还没真的发出去就不该像一条已经说过的话。
      //
      // 附件也跟着一起排队。以前这里只带走文字，输入框一清空，刚贴的图就没了：
      // 消息排上了、图从来没发出去。
      final queuedAttachments = fromComposer
          ? List<CompanionAttachmentDraft>.from(_pendingAttachments)
          : <CompanionAttachmentDraft>[];
      if (fromComposer) _clearComposer();
      // 模式也跟着这条消息一起排队，并从输入框上摘下：它已经属于那句话了。
      final queuedPlan = _planMode;
      final queuedThink = _tripleThink && !queuedPlan;
      setState(() {
        _queued.add(
          _QueuedMessage(
            text,
            attachments: queuedAttachments,
            plan: queuedPlan,
            think: queuedThink,
          ),
        );
        if (queuedPlan) _planMode = false;
        if (queuedThink) _tripleThink = false;
        // 附件已经属于这条排队消息，不再属于输入框。
        _pendingAttachments.removeWhere(queuedAttachments.contains);
      });
      return;
    }
    final revision = ++_viewRevision;
    final replyEpoch = ++_replyEpoch;
    const details = {
      '查看记忆': '记忆',
      '我的记忆': '记忆',
      '你记住了什么': '记忆',
      '查看任务': '任务',
      '我的任务': '任务',
      '有哪些定时任务': '任务',
      '我的能力': '能力',
      '你的能力': '能力',
      '设置模型': '连接大脑',
      '更换模型': '连接大脑',
      '授权文件夹': '文件授权',
      '取消文件授权': '文件授权',
    };
    final title = details[text.replaceAll(RegExp(r'[？?。]+$'), '')];
    if (title == null &&
        _conversation != null &&
        _detailTitle != '连接大脑' &&
        !_harness.sensitiveInput) {
      // A normal follow-up leaves informational pages. Otherwise closing the
      // card later restores the snapshot from before that follow-up.
      await _harness.leaveDetail();
      if (!mounted || revision != _viewRevision) return;
      _conversation = null;
      _detailTitle = null;
      _detailFromSettings = false;
      _taskView = false;
      _memoryView = false;
      _abilityView = false;
    }
    if (title != null && !_harness.sensitiveInput) {
      _conversation ??= (reply: _reply, message: _lastMessage);
      _detailTitle = title == '连接大脑' ? title : tr(title);
      _taskView = false;
      _memoryView = false;
      _abilityView = false;
    }
    // No capability dialog here. It claimed "this model cannot see images" up front, which is
    // wrong the moment a vision model is configured and read as a general statement about what the
    // assistant can do — the user pointed out that a CSV is readable while the notice said
    // otherwise. The truth is reported per item, after the fact, from what really entered the
    // request: images that cannot be used are filtered out and come back as not delivered.
    // Remembered so a failed turn can put the text back: it is cleared just below on the
    // assumption that the turn will be sent.
    final draftText = text;
    _moodTimer?.cancel();
    if (_notice != null) _dismissNotice();
    // A queued message was typed earlier, so clearing here would wipe a draft the
    // user has already started for the message after it. The clear belongs here, at the real
    // send point and keyed on where the text came from — not restored afterwards by the caller,
    // which loses the race against the awaited leaveDetail above.
    if (fromComposer && !fromQueue) _clearComposer();
    // Attachments are staged for this send and marked as in flight. Nothing is cleared here, so
    // a failure can leave the exact bytes available for the user to retry deliberately.
    // Images this model cannot take are left out of the request. They are kept, but they must not
    // look like they went out: after the turn is over they are marked with the real reason instead
    // of sitting in the composer as if still waiting to be sent. The bytes stay so a future model
    // or a deliberate retry can still use them.
    // 排队消息带着自己那份附件。
    //
    // 以前附件只在 fromComposer 时发，排队重发走的是 fromQueue，所以排队消息的
    // 图永远发不出去。现在这份从排队消息里取，不再看它是不是刚打完字发的。
    final carries = fromComposer
        ? _pendingAttachments.toList()
        : (queuedAttachments ?? const <CompanionAttachmentDraft>[]);
    final unsendableImages = !_harness.imageInputSupported
        ? carries.where((draft) => draft.mime.startsWith('image/')).toList()
        : <CompanionAttachmentDraft>[];
    final sending = carries
        .where(
          (draft) =>
              !draft.mime.startsWith('image/') || _harness.imageInputSupported,
        )
        .toList();
    // 这条用户消息自己带着刚发出去的图。
    //
    // 不挂的话，本地拼出来的这版只有文字；这一轮结束时接历史，后端的带图版会因为
    // 文字对得上而被本地无图版顶掉，图就没了（纯图消息没有文字可拼，吃的是后端那版，
    // 所以反而正常）。index 按 sending 内的顺序编号，与后端收集图片的顺序一致。
    final userImages = <CompanionImageRef>[
      for (var i = 0; i < sending.length; i++)
        if (sending[i].mime.startsWith('image/'))
          CompanionImageRef(
            index: i,
            mimeType: sending[i].mime,
            // 手上就有这张图，直接带下去。不带的话画面得先空着、再去后端取一遍，
            // 中间那段等待看起来就像图没发出去。
            //
            // 解不出字节不能连累发送：退回不带图的那一版，由组件自己去后端取。
            bytes: _tryDecode(sending[i].bytesBase64),
          ),
    ];
    // 这一轮带着什么模式，发送前就定下来：消息流里那条气泡要立刻戴上标签，
    // 不能等下一轮重读历史才补上——那中间看着就像计划模式没生效。
    final sendPlan = queuedPlan ?? _planMode;
    final sendThink = !sendPlan && (queuedThink ?? _tripleThink);
    setState(() {
      if (_pendingDream == _activeSessionId) _pendingDream = null;
      _busy = true;
      // 这一轮从此刻开始。放到 setState 里记，因为它和
      // _busy 必须同步——时长从它起算，晚记一点数字就少一点。
      _turnStartedAt = DateTime.now();
      _showCompleted = false;
      _partial = '';
      _reasoningText = '';
      _reasoningOpen = false;
      _turnMessages.clear();
      // Built-in quick actions display their translated label while retaining the
      // existing action identifier on the wire. Typed and queued text stays exact.
      _lastMessage =
          preset != null && !fromQueue && PupuL10n.messages.containsKey(text)
          ? tr(text)
          : _displayText(text);
      _mood = PupuMood.think;
      // 排队消息也要进消息流。
      //
      // 以前这里排掉了 fromQueue：排队那条确实发出去了、也拿到回复了，但对话里
      // 从来没有它这一条。回看时只看到回答，找不到自己问过什么，成了凭空冒出来的话。
      // “还在排队”不进流是对的（它还可能被删、被改），一旦真的发出去就必须入流。
      if (title == null && !_harness.sensitiveInput) {
        _thread = [
          ..._thread,
          CompanionMessage(
            'user',
            _lastMessage!,
            images: userImages,
            mode: sendPlan
                ? 'plan'
                : sendThink
                ? 'think'
                : null,
          ),
        ];
      }
    });
    if (!_expanded) {
      // A fresh send positions the compact card at its own new content. This is
      // the deliberate case, unlike a streamed segment that arrives while the
      // reader is looking further up.
      _jumpCompactToEnd();
    }
    for (final draft in sending) {
      draft.status = 'sending';
      draft.reason = null;
    }
    _harness.stageAttachments(sending);
    _sendingIds
      ..clear()
      ..addAll(sending.map((draft) => draft.id));
    _dispatched
      ..clear()
      ..addAll(sending);
    // 交出去就从输入框上方拿掉。这块区域是“还在你手里”的东西；一旦发出，它就属于消息流，
    // 继续挂在这里只会让人以为没发出去——之前要等后端逐条确认才移除，确认慢、只回一部分、
    // 或者干脆没回，附件就永远停在输入框上方。
    // 真发失败的，会在这一轮结束时通过消息里的提示告知，而不是靠谜一样残留的附件条。
    if (sending.isNotEmpty) {
      setState(() {
        _pendingAttachments.removeWhere(sending.contains);
      });
    }
    final CompanionReply response;
    // 计划只属于这一句话：发出去（无论成败）这一轮就算用过，不能默默泄到下一轮。
    // 总是显式写一次：上一次计划轮如果半路报错，后端可能还留着标记，不能跟着下一轮跑。
    _harness.planMode = sendPlan;
    _harness.tripleThink = sendThink;
    if (sendPlan) setState(() => _planMode = false);
    if (sendThink) setState(() => _tripleThink = false);
    try {
      response = await _harness.respond(text);
    } catch (error) {
      if (!mounted || replyEpoch != _replyEpoch) return;
      // Per-item, with the real reason. The staged bytes and the chips stay exactly as they
      // were: a failure must not throw away what the user chose, and a retry stays a
      // deliberate user action rather than something retried silently behind their back.
      _harness.stageAttachments(sending);
      if (mounted) {
        setState(() {
          // 附件已经发出前就从输入框拿掉了；这一轮没发出去，要原样放回去，
          // 否则用户刚选的图就凭空消失，只剩一句报错。
          for (final draft in sending) {
            draft.status = 'failed';
            draft.reason = '$error';
            if (!_pendingAttachments.contains(draft)) {
              _pendingAttachments.add(draft);
            }
          }
          // Restore the interaction here instead of rethrowing: an unhandled error left _busy
          // true, so the composer stayed stuck in the sending state and further input was lost.
          _busy = false;
          // 半路报错也要把轮次行收掉，不然它会停在第 1 轮装得还在想。
          _think = null;
          _thinkTicker?.cancel();
        });
        // Put the text back too — it was cleared on the assumption that the turn would be sent.
        // Only when the box is still empty, so anything typed since is never overwritten.
        if (fromComposer && !fromQueue && _input.text.trim().isEmpty) {
          _writeComposer(draftText);
        }
      }
      return;
    }
    // The reply's own completion state is deliberately NOT consulted here: completion is a task
    // state, and a turn can finish while an attachment never reached the model. Per-item delivery
    // arrives separately through onAttachmentResult.
    // 清空暂存只在界面还在的时候做：界面已经不在了，就不能把刚发出去的字节
    // 白白留在缓冲里等下一次发送误发。
    if (mounted) _harness.stageAttachments([]);
    if (mounted) {
      setState(() {
        // 附件在发出时就已经从输入框拿走了。这一轮结束时如果后端没有确认送达，
        // 就把没确认的那几张放回去，让用户看得见、能重试；已送达的当然不再回来。
        // 以前这里才做移除，所以“确认慢 / 只回一半 / 根本没回”的附件会一直挂在输入框上方。
        for (final draft in sending) {
          if (draft.status == 'sent') continue;
          draft.status = 'failed';
          draft.reason ??= tr("没有确认送达（任务完成不代表附件已被接收）");
          if (!_pendingAttachments.contains(draft)) {
            _pendingAttachments.add(draft);
          }
        }
        for (final draft in unsendableImages) {
          draft.status = 'failed';
          draft.reason = tr("当前模型不支持图片，这张图没有发送。");
          if (!_pendingAttachments.contains(draft)) {
            _pendingAttachments.add(draft);
          }
        }
      });
    }
    if (!mounted ||
        replyEpoch != _replyEpoch ||
        (title != null && revision != _viewRevision)) {
      return;
    }
    // Navigation into app-data pages does not invalidate the active chat request.
    // Keep its saved chat snapshot current while the user reads management pages.
    if (title == null && _conversation != null) {
      _conversation = (reply: response.text, message: _lastMessage);
    }
    // Captured before the reply replaces the visible text, so a completed reply
    // respects the same follow state the deltas did.
    final followThread = _threadScroll.hasClients && _threadScroll.offset < 80;
    final followCompact = _nearCompactBottom();
    setState(() {
      _busy = false;
      // 三思跑完了（无论成不成）：轮次状态行不能留在屏幕上装得还在想。
      _think = null;
      _thinkTicker?.cancel();
      // 这一轮结束了，窗口里残留的流式片段就不再属于任何东西。
      // 整段被洗成空的那种情况不会发 onMessage，只能在这里收。
      _partial = '';
      _reply = response.text;
      _mood = response.mood;
      // 回复已经完整回来了，排队还没出去的片段就不必再发了：
      // 它们已经是 response.text 的一部分，再发一遍反而重复。
      _pendingPartial.take();
      if ((_conversation == null || title == null) &&
          !_harness.sensitiveInput &&
          (_turnMessages.isEmpty || _turnMessages.last != response.text) &&
          // 贴表情那一轮，这句话就是那个表情本身：它已经挂在你说的话下面了。
          !isReactionEcho(_thread, response.text)) {
        _thread = [..._thread, CompanionMessage('assistant', response.text)];
      }
    });
    if (response.completed && _queued.isEmpty) _completed();
    // 这一轮里 Agent 可能装了空间（对话里说"放进空间"走的是 spaces_import）。
    // 不重读的话侧栏还是旧列表，用户要重启才看得到。
    unawaited(_loadSpaces());
    if (_expanded) {
      unawaited(
        _loadHistory(
          loadMessages:
              _conversation == null &&
              !['休息一下', '授权文件夹', '取消文件授权'].contains(text),
        ),
      );
      if (followThread) {
        _scrollToLatest();
      }
    } else {
      // 小窗也要重读：卡片和表情是这一轮里才写进会话的，不读就永远看不见，
      // 得切到大窗再切回来才补上。这一读不激活会话，不会擅自动已读位置。
      if (_conversation == null) {
        unawaited(_loadHistory(allowActivate: false));
      }
      if (followCompact) {
        _jumpCompactToEnd();
      }
    }
    if (_chat) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _chat) {
          _inputFocus.requestFocus();
        }
      });
    }
    if (_mood != PupuMood.sleep) {
      _moodTimer = Timer(const Duration(seconds: 4), () {
        if (mounted) {
          setState(() => _mood = PupuMood.idle);
        }
      });
    }
    if (_queued.isNotEmpty && !_historyLoading && !_viewingTask) {
      // Hand the next queued message over without waiting for another user action.
      unawaited(_sendQueuedHead());
    } else if (_previewSession != null && !_harness.backgroundBusy) {
      await _selectSession(_previewSession);
    }
  }

  /// What the thread may show for a sent message. Key-shaped text is replaced so a
  /// pasted credential never becomes visible history, whichever path sent it.
  String _displayText(String text) =>
      (_harness.sensitiveInput && !PupuL10n.isSetupControl(text)) ||
          RegExp(r'^sk-[\w-]{10,}').hasMatch(text)
      ? tr("密钥已安全提交")
      : text;

  /// Stopping a turn also cancels whatever was queued behind it, but the text goes
  /// back to the input box so nothing the user typed is silently lost.
  void _stopTurn() {
    _returnQueueToInput();
    unawaited(_harness.cancel());
  }

  /// 拼掉一条排队消息。它还没发出去，删掉就是删掉，不需要确认。
  void _removeQueued(_QueuedMessage item) {
    setState(() => _queued.remove(item));
  }

  /// 把一条排队消息拿回输入框改。取出来而不是就地改，是因为它已经排进去了，
  /// 用户改的时候希望看得到原文、能整句重写，而不是在一个小格子里修。
  void _editQueued(_QueuedMessage item) {
    setState(() {
      _queued.remove(item);
      final existing = _input.text.trim();
      _input.text = existing.isEmpty ? item.text : '${item.text}\n$existing';
      // 编辑是把这条消息整条拿回来重写，所以图也跟着回输入框；否则改个错字就把图弄没了。
      _pendingAttachments.addAll(
        restoreQueuedAttachments(item.attachments, into: _pendingAttachments),
      );
      // 模式也一样：这条本来就是挂着三思排进来的，拿回来改的时候标记得还在，
      // 否则改个错字、再发一次，三轮就只好默默变成一轮。
      if (item.plan) _planMode = true;
      if (item.think) _tripleThink = true;
    });
    _focusInput();
  }

  /// 排队太多时展开全部。弹窗只读列出，编辑和删除仍走主界面上那几个按钮，
  /// 避免同一件事有两套实现。
  Future<void> _openQueueSheet() async {
    if (_queued.isEmpty) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(tr("排队中的消息"), style: PupuType.label(context)),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                for (var i = 0; i < _queued.length; i += 1)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _queueRow(_queued[i], index: i),
                  ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(tr("知道了")),
          ),
        ],
      ),
    );
  }

  void _returnQueueToInput() {
    if (_queued.isEmpty) return;
    final pending = [..._queued];
    _queued.clear();
    final existing = _input.text.trim();
    _writeComposer(
      [
        if (existing.isNotEmpty) existing,
        ...pending.map((item) => item.text),
      ].join('\n'),
    );
    // 停止这一轮时，排队的图也要一起退回输入框，不能只在队伍里存在过。
    _pendingAttachments.addAll(
      restoreQueuedAttachments([
        for (final item in pending) ...item.attachments,
      ], into: _pendingAttachments),
    );
    // 撤回后合成一句话，只能挂一个模式：有计划的按计划，否则有三思的按三思。
    setState(() {
      if (pending.any((item) => item.plan)) {
        _planMode = true;
        _tripleThink = false;
      } else if (pending.any((item) => item.think)) {
        _tripleThink = true;
      }
    });
    if (mounted) setState(() {});
  }

  /// One shared query: concurrent events must not race their own catalog lookups, or
  /// an answer arriving late would rewind the identity another one already resolved.
  Future<void> _ensureActiveSession() =>
      _identityQuery ??= _syncActiveSession().whenComplete(() {
        _identityQuery = null;
      });

  /// Handles collaboration events strictly in arrival order, so a `done` cannot be
  /// applied before the `start` that gives it a turn to belong to.
  void _queueCollaboration(CompanionCollaboration event) {
    _collaborationChain = _collaborationChain
        .then((_) => _onCollaboration(event))
        .catchError((Object _) {});
  }

  /// Guidance is offered only when this card is showing the run that guidance may
  /// target: a live foreground user turn in this very session. Never for a task record,
  /// a background task or a collaboration turn.
  bool get _canSteer =>
      _run != null &&
      !_viewingTask &&
      !_historyLoading &&
      _run!.sessionId != null &&
      _run!.sessionId == _activeSessionId;

  /// Queued is not adopted. Only the SDK's own user message event turns guidance into
  /// `adopted`; anything left when the run ends arrives as `interrupted`, and its text
  /// is handed back into the box so nothing the user typed disappears.
  /// The backend went away. Guidance that was queued but never adopted comes back into
  /// the box exactly once, and the run binding is dropped so the card stops waiting for
  /// an adoption that can no longer arrive. Nothing is replayed: tasks and commands stay
  /// untouched, and a reconnect starts from a clean binding.
  void _onTransportLost() {
    if (!mounted) return;
    final orphaned = _guidance.entries.toList();
    _guidance.clear();
    _run = null;
    for (final entry in orphaned) {
      final session = _guidanceSession.remove(entry.key);
      _restoreGuidanceAttachments(entry.key);
      final text = entry.value;
      if (text.isEmpty) continue;
      // Back to its own session's draft — never into a chat the user is looking at now.
      if (session == null || session == _activeSessionId) {
        if (!_input.text.contains(text)) _appendToInput(text);
      } else {
        // Use the app's own per-session draft store: switching back to that chat then
        // shows the text exactly where it belongs, with no second source of truth.
        final existing = _sessionDrafts[session];
        _sessionDrafts[session] = [
          if (existing != null && existing.isNotEmpty) existing,
          text,
        ].join('\n');
      }
    }
    _guidanceSession.clear();
    setState(() {});
  }

  /// Machine sleep/wake arrives from the native side; the phase is only ever 'sleep' or
  /// 'wake' (lock screen is not wired), and a stale generation is ignored. Nothing here
  /// replays work: it only suspends and resumes the run's timers.
  Future<void> _onSleepLifecycle(Object? arguments) async {
    if (arguments is! Map) return;
    final phase = arguments['phase'];
    if (phase != 'sleep' && phase != 'wake') return;
    final generation = arguments['generation'];
    if (generation is int) {
      if (generation <= _sleepGeneration) return;
      _sleepGeneration = generation;
    }
    await _harness.setLifecycle(
      phase as String,
      generation: generation is int ? generation : null,
    );
  }

  /// Puts the pictures of a guidance that never landed back into the composer. They left on
  /// the ACK, so without this an interrupted steering would keep the words and lose the image.
  void _restoreGuidanceAttachments(String guidanceId) {
    final drafts = _guidanceAttachments.remove(guidanceId);
    if (drafts == null || drafts.isEmpty) return;
    for (final draft in drafts) {
      if (_pendingAttachments.contains(draft)) continue;
      _pendingAttachments.add(draft);
    }
  }

  /// 贴表情已经在后端落在你那条消息上了。实时这条路上，模型可能把表情也写成了
  /// 正文，那一条气泡刚刚已经铺进了消息流；等历史里再把表情挂回来就会显得同一个
  /// 回应说了两遍。收到事件就把它收回，并顺手把表情挂到最后一条用户消息上——
  /// 和重读历史的规则一致。
  void _onReact(CompanionReact react) {
    if (!mounted) return;
    setState(() {
      _thread = foldReaction(_thread, react);
      // 小窗的实时正文读的是 turnMessages（不是线程），同一个表情也得从这里收走，
      // 否则大窗只有一份、小窗还在自己下面又顶一个。
      _turnMessages.removeWhere(isEmojiOnlyReply);
    });
  }

  void _onGuidance(CompanionGuidance event) {
    if (!mounted) return;
    // Guidance belongs to one session and one run: an event from another chat or from an
    // older run must never touch what this card is showing.
    final run = _run;
    if (event.sessionId != null &&
        _activeSessionId != null &&
        event.sessionId != _activeSessionId) {
      return;
    }
    if (run != null &&
        event.targetRunId != null &&
        event.targetRunId != run.requestId) {
      return;
    }
    // With no run on screen only an interrupted delivery still means something: it is
    // the tail of a run that just ended.
    if (run == null && event.phase != 'interrupted') return;
    if (event.phase == 'queued') {
      setState(() {
        _guidance[event.guidanceId] = event.text;
        _guidanceSession[event.guidanceId] =
            event.sessionId ?? _activeSessionId;
      });
      return;
    }
    if (event.phase == 'adopted') {
      // 这张图得跟文字一起挂在这条用户消息上。只拼文字的话，图片看起来就是
      // 「发出去就没了」：输入框里的图已经被收走，而屏幕上那条消息又没图；
      // 等这一轮结束接历史时，本地这版无图消息还会把后端的带图版顶掉。
      final pictures =
          _guidanceAttachments[event.guidanceId] ??
          const <CompanionAttachmentDraft>[];
      setState(() {
        _guidance.remove(event.guidanceId);
        _guidanceSession.remove(event.guidanceId);
        _guidanceAttachments.remove(event.guidanceId);
        _thread = [
          ..._thread,
          CompanionMessage(
            'user',
            event.text,
            images: [
              for (var i = 0; i < pictures.length; i++)
                CompanionImageRef(
                  index: i,
                  mimeType: pictures[i].mime,
                  bytes: _tryDecode(pictures[i].bytesBase64),
                ),
            ],
          ),
        ];
      });
      return;
    }
    // `interrupted`: unconsumed guidance is handed back. The backend sends each one
    // once, but an untracked delivery must still not be dropped on the floor.
    _guidance.remove(event.guidanceId);
    _guidanceSession.remove(event.guidanceId);
    setState(() => _restoreGuidanceAttachments(event.guidanceId));
    if (event.text.isEmpty || _input.text.contains(event.text)) {
      return;
    }
    _appendToInput(event.text);
  }

  /// Sends what is in the box as guidance to the running turn. A refusal is surfaced
  /// verbatim: guidance is never silently downgraded into an ordinary send.
  Future<void> _steerFromInput() async {
    // 计划 / 三思是「整轮」的属性：插话插不进已经开始的轮，改变不了轮数，也换不了
    // 已经定下的工具表。硬插进去只能把标记默默丢掉——那比插不进去更糟。
    // 所以挂着模式时，这一下就当成普通回车：照样排队，轮到它时真的三思。
    if (_planMode || _tripleThink) {
      await _send();
      return;
    }
    final run = _run;
    final typed = _input.text.trim();
    if (typed.isEmpty || run == null || run.sessionId == null || !_canSteer) {
      return;
    }
    // Freeze what is actually being submitted *before* the await. Reading the list
    // after the ACK would also consume quotes staged while it was in flight.
    final sent = [..._quotes];
    final sentIn = run.sessionId;
    // The staged quotes travel with the guidance exactly as they would with a normal
    // send. Without this they would be cleared on ACK while never reaching the model.
    final text = _composeWithQuotes(typed);
    // Pictures staged beside the guidance go with it. Before this only the words made the
    // trip: the running turn got the text and the picture sat in the composer, so a steering
    // message with an image arrived without it.
    final steeredImages = _pendingAttachments
        .where(
          (draft) =>
              draft.status == 'pending' && draft.mime.startsWith('image/'),
        )
        .toList();
    final guidanceId = 'g${DateTime.now().microsecondsSinceEpoch}';
    final result = await _harness.steer(
      guidanceId: guidanceId,
      text: text,
      sessionId: run.sessionId!,
      targetRunId: run.requestId,
      runEpoch: run.epoch,
      attachments: steeredImages,
    );
    if (!mounted) return;
    if (!result.accepted) {
      // A refusal leaves the whole draft, pictures included, untouched.
      setState(() {
        _steerRefusal = result.reason;
        _steerRefusalFromQueue = false;
      });
      return;
    }
    // Only the quotes that actually went out are consumed: anything staged while the
    // ACK was in flight stays in the box for the next message. Matching is by identity,
    // so deleting a quote and re-adding the same text is a different quote.
    final sentIds = sent.map((quote) => quote.id).toSet();
    setState(() {
      _quotes.removeWhere((quote) => sentIds.contains(quote.id));
      // The ACK can land after the user switched chats; that chat's saved draft still
      // owns the quotes that were delivered.
      if (sentIn != null) {
        _sessionQuotes[sentIn]?.removeWhere(
          (quote) => sentIds.contains(quote.id),
        );
      }
      _steerRefusal = null;
      // The pictures are inside the running turn now; they must not also stay staged.
      if (steeredImages.isNotEmpty) {
        final ids = steeredImages.map((draft) => draft.id).toSet();
        _pendingAttachments.removeWhere((draft) => ids.contains(draft.id));
        _guidanceAttachments[guidanceId] = steeredImages;
      }
    });
    // Only consume the box if it still holds exactly what was steered: a draft typed
    // while the ACK was in flight must survive.
    if (_input.text.trim() == typed) {
      _endHistoryBrowsing();
      _input.clear();
    }
  }

  /// Appends text to whatever is in the box, keeping the caret at the end.
  void _appendToInput(String text) {
    final existing = _input.text.trim();
    _writeComposer([if (existing.isNotEmpty) existing, text].join('\n'));
  }

  /// Resolves which chat this card is showing. The compact card may never open the
  /// expanded window, so this cannot wait for `_loadHistory` to run.
  Future<void> _syncActiveSession() async {
    final revision = _sessionRevision;
    try {
      final catalog = await _harness.listSessions();
      // A session switch while this was in flight wins: the old answer is stale.
      if (!mounted || revision != _sessionRevision) return;
      setState(() => _activeSessionId = catalog.activeId);
    } catch (_) {
      // Stay unknown: a collaboration turn for an unknown session is not rendered, and
      // the next event tries again rather than the app guessing.
    }
  }

  /// Follows a collaboration turn that an external process started inside this
  /// session. Without this the card would keep showing the last reply the user saw
  /// and the exchange with Codex would never appear in compact mode.
  Future<void> _onCollaboration(CompanionCollaboration event) async {
    if (!mounted || _viewingTask) return;
    // A collaboration message can target a chat this card is not showing, and it never
    // activates it, so a foreign turn must not write into the visible thread. The
    // identity is asked for when it is still unknown — never inferred from the event.
    if (_activeSessionId == null) await _ensureActiveSession();
    if (!mounted || _viewingTask) return;
    if (_activeSessionId == null || event.sessionId != _activeSessionId) return;
    if (event.phase == 'start') {
      // A user turn owns the card while it runs; a new collaboration turn waits it out.
      if (_busy) return;
      if (_collaborationId == event.id) return;
      final heading = (event.text ?? '').trim();
      setState(() {
        _collaborationId = event.id;
        _collaborationBusy = true;
        _showCompleted = false;
        _partial = '';
        _reasoningText = '';
        _reasoningOpen = false;
        _turnMessages.clear();
        _lastMessage = heading.isEmpty ? tr("Codex 发来一条协作消息") : heading;
        if ((_taskView || _memoryView || _abilityView) &&
            _conversation != null) {
          _conversation = (reply: _conversation!.reply, message: _lastMessage);
        }
        // Both remote chat and collaboration inputs belong in the visible history.
        // Keep the full body: the first line is often only the sender's identity.
        if (heading.isNotEmpty) {
          _thread = [
            ..._thread,
            CompanionMessage('user', event.historyText ?? heading),
          ];
        }
        _mood = PupuMood.think;
      });
      return;
    }
    // Only the turn that is already on screen may extend or finish it, so a stale delta
    // or an older turn's result cannot overwrite what the user is reading.
    if (_collaborationId != event.id) return;
    if (event.phase == 'message') {
      if (_busy) return;
      final text = event.text?.trim();
      if (text == null || text.isEmpty) return;
      setState(() {
        _turnMessages.add(text);
        _partial = '';
        _reasoningText = '';
        _reasoningOpen = false;
        _thread = [..._thread, CompanionMessage('assistant', text)];
      });
      return;
    }
    if (event.phase == 'delta') {
      if (_busy) return;
      setState(() => _partial += event.text ?? '');
      return;
    }
    // `done` or `failed`. A reply only comes with `done`; `failed` just stops waiting.
    final reply = event.text?.trim();
    setState(() {
      _collaborationId = null;
      _collaborationBusy = false;
      _partial = '';
      _reasoningText = '';
      _reasoningOpen = false;
      _mood = PupuMood.idle;
      if (reply == null || reply.isEmpty) return;
      // 贴表情那一轮，reply 就是那个表情。它已经挂在上面那条消息下了（历史里是
      // react 字段），这里再铺一条「Pupu + 表情」的气泡，同一个回应就在屏幕上
      // 出现两次。只吞纯表情；带字的回复（「好的 👍」）照常显示。
      if (isEmojiOnlyReply(reply)) return;
      _reply = reply;
      if ((_taskView || _memoryView || _abilityView) && _conversation != null) {
        _conversation = (reply: reply, message: _lastMessage);
      }
      _turnMessages
        ..clear()
        ..add(reply);
      if (_thread.isEmpty ||
          _thread.last.role != 'assistant' ||
          _thread.last.text != reply) {
        _thread = [..._thread, CompanionMessage('assistant', reply)];
      }
    });
    if (event.phase == 'done' && event.completed) _completed();
  }

  @override
  /// 窗口是不是在前台。通知只看这个，不看「会话是不是开着」。
  ///
  /// 一直开着同一个会话、人早就切到别的应用去了——那才是最该提醒的时候；
  /// 而人正盯着屏幕时弹一条只是噪音。以前拿「这个会话开着」当「人在看」，
  /// 于是只要不换会话就永远收不到提醒。
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!mounted) return;
    setState(() => _appActive = state == AppLifecycleState.resumed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _idleWatch?.cancel();
    _thinkTicker?.cancel();
    _searchTimer?.cancel();
    _searchController.dispose();
    _searchFocus.dispose();
    _harness.onThinking = null;
    _renameController.dispose();
    _spaceRenameController.dispose();
    _moodTimer?.cancel();
    unawaited(_native('cancelSpeechInput'));
    _desktop.setMethodCallHandler(null);
    _clock.dispose();
    _threadScroll.dispose();
    _compactScroll.dispose();
    _input.dispose();
    _previewInput.dispose();
    _inputFocus.dispose();
    for (final timer in _hoverReset.values) {
      timer.cancel();
    }
    _hoverReset.clear();
    _harness.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    // 大窗的底色就是内容面的颜色：亮色下是白，深色下是深灰。
    backgroundColor: _expanded
        ? PupuColors.of(context).surface
        : Colors.transparent,
    body: _expanded
        ? _largeWindow()
        : _island
        ? _islandWindow()
        : ClipRect(
            clipper: _DesktopClipper(_desktopClip),
            child: SizedBox.expand(
              child: Stack(
                children: [
                  if (_chat)
                    Positioned(
                      left: 16,
                      top: 16,
                      width: 348,
                      height: 332,
                      child: TweenAnimationBuilder<double>(
                        tween: Tween(begin: 0, end: 1),
                        duration: const Duration(milliseconds: 220),
                        curve: Curves.easeOutCubic,
                        child: _chatCard(),
                        builder: (_, progress, child) => Opacity(
                          opacity: progress,
                          child: Transform.translate(
                            offset: Offset(0, 10 * (1 - progress)),
                            child: Transform.scale(
                              scale: 0.97 + 0.03 * progress,
                              alignment: Alignment.bottomCenter,
                              child: child,
                            ),
                          ),
                        ),
                      ),
                    ),
                  Positioned(
                    key: const ValueKey('desktop-pet'),
                    left: _petLeft,
                    top: _petTop,
                    width: _petWidth,
                    height: _petHeight,
                    child: Semantics(
                      label: tr("pupu，点击聊天，拖动移动"),
                      button: true,
                      child: MouseRegion(
                        cursor: SystemMouseCursors.click,
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTapDown: (_) {
                            _petVoiceHeld = false;
                            setState(() => _press = 1);
                          },
                          onTapUp: (_) {
                            setState(() => _press = 0);
                            if (!_petVoiceHeld) _togglePetChat();
                          },
                          onTapCancel: () => setState(() => _press = 0),
                          onPanStart: (_) {
                            setState(() => _press = .3);
                          },
                          onPanEnd: (_) {
                            setState(() => _press = 0);
                          },
                          onPanCancel: () {
                            setState(() => _press = 0);
                          },
                          child: AnimatedBuilder(
                            animation: _clock,
                            builder: (_, _) => PupuCharacter(
                              working: _working,
                              key: ValueKey(_dockSide),
                              size: const Size(_petWidth, _petHeight),
                              time: _clock.value * 86400,
                              mood: _mood,
                              gaze: _approach,
                              drag: _dragImpulse,
                              listening: _voiceListening,
                              completed: _showCompleted,
                              canDoze: !_chat && _notice == null,
                              press: _press,
                              dockSide: _dockSide,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
  );

  // The compact card grows downwards, so following means jumping to the end.
  // This reports whether the view is close enough to be worth following.
  bool _nearCompactBottom() {
    if (!_compactScroll.hasClients) return true;
    final position = _compactScroll.position;
    return position.pixels >= position.maxScrollExtent - 48;
  }

  void _jumpCompactToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_compactScroll.hasClients) return;
      final position = _compactScroll.position;
      if (position.pixels < position.maxScrollExtent) {
        position.jumpTo(position.maxScrollExtent);
      }
    });
  }

  void _scrollToLatest() {
    // 两帧之后再跳：这一帧先把新的 itemCount 排完，下一帧才有真实的最大偏移可选。
    // 只跳一次往往落在重排前的坐标上，看起来就是「新消息进来了但画面还停在上面」，
    // 用户读到的是旧的那一段。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_threadScroll.hasClients) return;
      _threadScroll.jumpTo(0);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_threadScroll.hasClients) return;
        if (_threadScroll.offset == 0) return;
        _threadScroll.jumpTo(0);
      });
    });
  }

  Widget _islandWindow() => ClipRRect(
    borderRadius: BorderRadius.vertical(
      bottom: Radius.circular(_chat ? 24 : 10),
    ),
    child: ColoredBox(
      color: Colors.black,
      child: Column(
        children: [
          Semantics(
            key: const ValueKey('island-header'),
            label: tr("Pupu 灵动岛，点击聊天，长按语音输入"),
            button: true,
            child: MouseRegion(
              cursor: SystemMouseCursors.click,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTapDown: (_) => _petVoiceHeld = false,
                onTapUp: (_) {
                  // Tapping the island acknowledges a finished task.
                  _acknowledgeCompleted();
                  if (!_petVoiceHeld) _togglePetChat();
                },
                child: SizedBox(
                  height: _islandBarHeight,
                  child: Row(
                    children: [
                      Expanded(
                        child: Center(
                          child: AnimatedBuilder(
                            animation: _clock,
                            builder: (_, _) => PupuCharacter(
                              working: _working,
                              key: const ValueKey('island-face'),
                              size: Size(
                                (_islandBarHeight * 1.35).clamp(0.0, 40.0),
                                _islandBarHeight,
                              ),
                              island: true,
                              listening: _voiceListening,
                              completed: _showCompleted,
                              time: _clock.value * 86400,
                              mood: _mood,
                              gaze: Offset.zero,
                              press: _voiceListening ? .3 : 0,
                            ),
                          ),
                        ),
                      ),
                      SizedBox(
                        key: const ValueKey('island-camera-gap'),
                        width: _islandNotchWidth,
                        height: _islandBarHeight,
                      ),
                      Expanded(
                        child: Center(
                          child: Tooltip(
                            message: _voiceListening
                                ? tr("正在听")
                                : _notice != null || _pendingDream != null
                                ? tr("有新消息")
                                : _working
                                ? tr("正在忙")
                                : _showCompleted
                                ? tr("这轮已完成")
                                : _chat
                                ? tr("收起")
                                : tr("点击聊天"),
                            child: _working
                                ? SizedBox(
                                    width: 12,
                                    height: 12,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 1.5,
                                      color: PupuColors.of(context).focus,
                                    ),
                                  )
                                : _pendingDream != null && !_chat && !_voiceListening && _notice == null
                                ? Badge(
                                    key: const ValueKey('island-dream'),
                                    backgroundColor: PupuColors.of(context).focus,
                                    child: const PupuIcon(
                                      PupuSymbol.chat,
                                      size: 16,
                                      color: Colors.white,
                                    ),
                                  )
                                : _showCompleted
                                ? PupuIcon(
                                    PupuSymbol.check,
                                    key: const ValueKey('island-completed'),
                                    size: 16,
                                    color: PupuColors.of(context).success,
                                  )
                                : PupuIcon(
                                    _voiceListening
                                        ? PupuSymbol.mic
                                        : _notice != null
                                        ? PupuSymbol.clock
                                        : _chat
                                        ? PupuSymbol.close
                                        : PupuSymbol.chat,
                                    size: 14,
                                    color: _voiceListening || _notice != null
                                        ? PupuColors.of(context).focus
                                        : PupuColors.of(context).muted,
                                  ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          if (_chat)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                child: TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: 1),
                  duration: const Duration(milliseconds: 180),
                  builder: (_, progress, child) =>
                      Opacity(opacity: progress, child: child),
                  child: _chatCard(),
                ),
              ),
            ),
        ],
      ),
    ),
  );

  Future<void> _setExpanded(
    bool expanded, {
    bool notifyNative = true,
    bool forceNative = false,
  }) async {
    // forceNative 用于「用户明确要求收起」这类场景：两侧状态可能已经错位
    // （原生还开着大窗口而 Dart 认为已收起），此时不能因为状态相同就早退，
    // 必须把指令真发到原生，否则窗口永远收不掉。
    if (_expanded == expanded && !forceNative) return;
    if (expanded && !_chat) await _setChat(true);
    // 通知原生失败不能拖住 Dart 侧的状态：启动早期窗口可能还没准备好，
    // 那时如果直接抛出去，setState 和 _loadHistory 都跑不到，界面就停在旧形态、
    // 历史也空着。状态下定后 _syncRegions 会再通知一次。
    if (notifyNative) {
      try {
        await _native('setExpanded', expanded);
      } catch (_) {
        // 原生没收到也继续，下一帧的 setRegions 会把它拉回正轨。
      }
    }
    if (!mounted) return;
    setState(() {
      _expanded = expanded;
      _desktopClip = null;
      _dockSide = null;
    });
    _syncRegions();
    if (expanded) {
      await _loadHistory();
    } else if (_viewingTask) {
      _viewingTask = false;
      await _loadHistory();
      if (mounted) {
        setState(() {
          _lastMessage = _thread
              .where((m) => m.role == 'user')
              .lastOrNull
              ?.text;
          _reply =
              _thread.where((m) => m.role == 'assistant').lastOrNull?.text ??
              _harness.initialReply;
        });
      }
    }
  }

  void _tapSession(CompanionSession session) {
    final now = DateTime.now();
    final previous = _lastRowTap;
    // 双击同一行 = 改名。
    //
    // 以前这里还要求「这一行已经是选中状态」，本意是不让单击选中被抢走。但那条件
    // 把最常见的情况排除了：双击一个**没打开过**的会话，第一下才开始加载历史，
    // 第二下 sees 选中状态还没落定，于是既不选中也不改名，看起来就是没反应。
    // 现在只看「同一行 + 400ms 内」，误判的代价最多是快速连点两下进编辑框，取消就行。
    _lastRowTap = (at: now, id: session.id);
    if (previous != null &&
        previous.id == session.id &&
        now.difference(previous.at) < const Duration(milliseconds: 400) &&
        session.kind != 'task') {
      _lastRowTap = null;
      _beginRename(session);
      return;
    }
    final selected = _previewSession?.id ?? _selectedSession;
    // Reopening the current chat starts a history load and disables this row,
    // swallowing the second click of a real double click over a slow RPC.
    if (selected == session.id &&
        _pendingDream != session.id &&
        !_settings &&
        !_taskView &&
        _detailTitle == null &&
        _conversation == null) {
      return;
    }
    _selectSession(session);
  }

  void _beginRename(CompanionSession session) {
    // Task rows are read-only records; their title belongs to the task itself.
    //
    // 这里故意不拦 _historyLoading：双击一个没打开的会话时，第一下就开始加载历史，
    // 第二下必然撞上它。改名只动本地编辑状态（_renamingSession），跟历史无关；
    // 加载完 setState 重建列表时，只要 _renamingSession 还在，那一行就还是编辑态。
    if (_busy || _harness.backgroundBusy) {
      // 以前静默 return：双击没反应，看着像双击没识别到。
      // 现在有一轮在跑就直接说清楚，用户不用猜是自己点错还是功能坏了。
      _toast(tr("正在工作，等这一轮结束再改名。"));
      return;
    }
    if (session.kind == 'task') return;
    setState(() {
      _renamingSession = session.id;
      _renameController.text = session.title;
      _renameController.selection = TextSelection(
        baseOffset: 0,
        extentOffset: session.title.length,
      );
    });
  }

  Future<void> _commitRename(CompanionSession session) async {
    if (_renamingSession != session.id) return;
    final title = _renameController.text.replaceAll(RegExp(r'\s+'), ' ').trim();
    setState(() => _renamingSession = null);
    if (title.isEmpty || title == session.title) return;
    try {
      await _harness.renameSession(session.id, title);
      if (!mounted) return;
      await _loadHistory(loadMessages: false);
    } catch (_) {
      if (!mounted) return;
      _toast(tr("这个名字没改成，请重试。"));
    }
  }

  /// 后端那边的会话变了就重读。变的可能是任何一轮：另一头派出去的活干完了、
  /// 定时任务跑完了、手机上发了一句。
  ///
  /// 只在这种时候读：界面空闲、确实在看某个会话。忙的时候不问——那一轮结束
  /// 本来就会刷新，再挤一次只是让激活读排到队尾。
  Future<void> _watchForExternalWords() async {
    if (!mounted || _working || _openingChat) return;
    final id = _viewingTask ? null : _activeSessionId;
    if (id == null || id.isEmpty) return;
    String? revision;
    try {
      revision = await _harness.sessionRevision(id);
    } catch (_) {
      return;
    }
    if (!mounted || revision == null || _busy || _collaborationBusy || _historyLoading ||
        id != _activeSessionId || _viewingTask) {
      return;
    }
    // 未打开的梦由显式打开会话处理，轮询不能抢先滚动或消除未读。
    if (_pendingDream == id) return;
    final previous = _seenRevision;
    _seenRevision = revision;
    // 第一次只记基线：开屏那一次已经有请求在替我们读了。
    if (previous == null || previous == revision) return;
    await _loadHistory(allowActivate: _chat && _appActive);
  }

  Future<void> _loadHistory({
    bool loadMessages = true,
    bool allowActivate = true,
    bool retry = true,
  }) async {
    // A newer load wins over any identity query that is still in flight.
    ++_sessionRevision;
    // 只有真正会写消息流的那一次才推 revision。侧栏刷新（loadMessages: false）
    // 本来就不写 _thread，但它以前也推一次，于是会把刚拿到 300 条历史、还没来得及
    // 落盘的那次完整加载判成"过期"丢掉——启动时停在欢迎语就是这么来的。
    if (loadMessages) ++_historyRevision;
    final revision = _historyRevision;
    // 一轮正在跑的时候不发起激活读。激活读要改「当前会话 / 已读位置」，而后端故意
    // 不让它插队（那份状态运行中的那一轮也在读），于是它会排到模型跑完为止，
    // 遇上长回答就超时，界面上就是隔一阵冒一次「会话列表更新失败」。
    // 忙的时候退成只读预览：内容照样显示，只是不替用户标已读——等他真看见再说，
    // 这也更像「看过了才算看过」本来该有的意思。
    //
    // 判定用 _working 而不是单单 _busy：协作轮和后台任务同样占着后端那条单例，
    // 只堵一种来源的话，另外两种照样会把激活读排到队尾。
    try {
      final catalog = await _harness.listSessions();
      if (!mounted || revision != _historyRevision) return;
      // 用后端给的 busy 判断，而不是只看本地状态：后台任务或定时任务在跑、
      // activity 事件还没到时，本地会以为是空闲，于是把激活读排到模型轮后面。
      final canActivate = allowActivate && !_working && !catalog.busy;
      final fallback = catalog.sessions.isEmpty ? null : catalog.sessions.first.id;
      final id = _viewingTask ? _selectedSession : (catalog.activeId ?? fallback);
      final wasWorking = _busy || _collaborationBusy;
      // 刷新也走窗口：这条路径每轮、每次活动都会跑，整份读一次的代价会反复付。
      // 上限取「屏幕上的条数」和默认窗口里的较大者，已经往上翻过的那一段不会因为
      // 一次刷新被抽掉。
      final window = _thread.length > _historyWindow
          ? _thread.length
          : _historyWindow;
      final page = loadMessages && id != null
          ? await _harness.openSessionWindow(
              id,
              activate: !_viewingTask && canActivate && id != _pendingDream,
              limit: window,
            )
          : null;
      final messages = page?.messages;
      if (!mounted || revision != _historyRevision) return;
      setState(() {
        // 删过的不再回来：删除请求发出去到后端真的写进索引之间，可能会有一次
        // 早出发的 list_sessions 把旧快照交回来，那一行就会重新冒出来。
        // 以本地这个「刚删掉」的集合为准，后端确认之后它自然也不会在里面。
        _sessions = [
          for (final each in catalog.sessions)
            if (!_deletedSessions.contains(each.id)) each,
        ];
        // 清单只说「这一轮在做什么」。
        //
        // 只认后端进程里活着的那份：它代表真的在跑的任务。历史里那份
        // （page.plan）不读——那是上一轮结束时的快照，读回来会让早就做完的
        // 清单永久占着顶部，还停在当时的进度。
        final live = catalog.plan;
        final resolved = live != null && (live.sessionId == null || live.sessionId == id)
            ? live
            : null;
        if (resolved != null) {
          _plan = resolved;
        } else if (_plan != null && _plan!.sessionId != null && _plan!.sessionId != id) {
          _plan = null;
        }
        _selectedSession = id;
        // What this card is showing. A collaboration turn for any other chat is ignored.
        _activeSessionId = id;
        if (messages != null) {
          _seenRevision = page?.revision ?? _seenRevision;
          _thread = alignThread(
            _thread,
            messages,
            busy: wasWorking || _busy || _collaborationBusy,
          );
          _closeCardsBeforeLatestUser();
          if (page != null) _historyTotal = page.total;
        }
        _historyError = null;
      });
      if (messages != null) _scrollToLatest();
      // 刚给会话消了未读，角标跟着重算。
      unawaited(_refreshUnread());
    } catch (error) {
      // 把真实原因留下。以前这里吃成 `catch (_)`，遇到「更新失败」只能猜——
      // 到底是超时、是模型还在跑、还是会话文件坏了，界面上一字不差，
      // 排查时只能一遍遍重试。
      debugPrint('[pupu] 刷新会话列表失败: $error');
      // 这一趟多半是带激活读排到了模型轮后面，超时了。换成只读再试一次，
      // 不让侧栏冒一行错误——列表宁愿停在旧快照上。
      if (retry && mounted && revision == _historyRevision) {
        await Future<void>.delayed(const Duration(milliseconds: 1500));
        if (!mounted || revision != _historyRevision) return;
        return _loadHistory(
          loadMessages: loadMessages,
          allowActivate: false,
          retry: false,
        );
      }
      if (mounted && revision == _historyRevision) {
        setState(
          () => _historyError = _sessions.isEmpty
              ? tr("暂时无法读取会话")
              : tr("会话列表更新失败"),
        );
      }
    }
  }

  /// 一张卡只在它自己那一轮里有效。
  ///
  /// “已经答过”只记在内存里，活不过重启：重新读回历史时，几轮前的旧问题会整整齐齐地
  /// 又能点。用位置判：最新一条用户消息之前的卡，都是用户已经用别的话走过去的，一律
  /// 当作翻篇；那一轮之后的才可能是还在等回答的。
  void _closeCardsBeforeLatestUser() {
    for (final id in staleChoiceIds(_thread)) {
      _choicesMade.putIfAbsent(id, () => '');
    }
  }

  /// 还能往上翻多少：屏幕上的条数比会话里的少，就说明前面还有没取的那一段。
  bool get _hasEarlierMessages {
    final held = _thread.where((each) => each.id != null).length;
    return held < _historyTotal;
  }

  /// 载入更早的一段。
  ///
  /// 消息列表是倒序的（最新在底部），往前插一段不会改变已有项在屏幕上的位置：
  /// 每一项的索引都是从末尾算的，前面插多少都不动它。
  Future<void> _loadEarlierMessages() async {
    final id = _selectedSession;
    if (id == null || _historyLoadingEarlier) return;
    final held = _thread.where((each) => each.id != null).length;
    if (held >= _historyTotal) return;
    setState(() => _historyLoadingEarlier = true);
    try {
      final page = await _harness.openSessionWindow(
        id,
        limit: _historyWindow,
        offset: held,
      );
      if (!mounted || page.messages.isEmpty) return;
      final known = {
        for (final each in _thread)
          if (each.id != null) each.id,
      };
      setState(() {
        _thread = [
          for (final each in page.messages)
            if (each.id == null || !known.contains(each.id)) each,
          ..._thread,
        ];
        _historyTotal = page.total;
      });
    } catch (_) {
      if (mounted) {
        setState(() => _historyError = tr("更早的消息暂时没读到，请重试。"));
      }
    } finally {
      if (mounted) setState(() => _historyLoadingEarlier = false);
    }
  }

  Future<void> _selectSession(CompanionSession? session) async {
    unawaited(_cancelVoice());
    // 换了会话，上一次的修订号就不算数了：拿它去比只会多读或漏读。
    _seenRevision = null;
    if (_historyLoading) return;
    if (_working) {
      if (session == null) return;
      if (session.id == _selectedSession) {
        setState(() {
          _previewSession = null;
          _previewMessages = [];
        });
        return;
      }
      setState(() => _historyLoading = true);
      try {
        final messages = await _harness.openSession(session.id);
        if (mounted) {
          setState(() {
            _previewSession = session;
            _previewMessages = messages;
          });
        }
      } catch (_) {
        if (mounted) setState(() => _historyError = tr("这段会话暂时没打开，请重试。"));
      } finally {
        if (mounted) {
          setState(() => _historyLoading = false);
          if (!_working) {
            if (_queued.isNotEmpty) {
              unawaited(_sendQueuedHead());
            } else if (_previewSession != null) {
              unawaited(_selectSession(_previewSession));
            }
          }
        }
      }
      return;
    }
    ++_historyRevision;
    // A session switch also invalidates any identity query still in flight.
    ++_sessionRevision;
    // Queued messages belong to the conversation they were typed in. Pending guidance
    // stays tracked: it is returned to the draft of the session it belongs to, so
    // switching chats never dumps another chat's text into this box.
    _queued.clear();
    setState(() => _historyLoading = true);
    try {
      await _harness.leaveDetail();
      if (_selectedSession != null) {
        _sessionDrafts[_selectedSession!] = _input.text;
        _sessionQuotes[_selectedSession!] = [..._quotes];
      }
      final selected = session ?? await _harness.newSession();
      if (selected == null) return;
      // 只有任务会话是只读记录，开它不改变「当前会话」；普通对话和项目都是真在看的会话，
      // 必须让后端一并把它记成当前会话——不然紧接着的刷新会把选中状态拽回上一条，
      // 屏幕上还是新会话的内容，脚下却已经换成了旧会话。
      final messages = await _harness.openSession(
        selected.id,
        activate: selected.kind != 'task',
      );
      if (!mounted) return;
      setState(() {
        _settings = false;
        _detailFromSettings = false;
        _previewSession = null;
        _previewMessages = [];
        _selectedSession = selected.id;
        _viewingTask = selected.kind == 'task';
        _thread = messages;
        _conversation = null;
        _returnToAbility = false;
        _abilityFromSettings = false;
        _detailTitle = null;
        _taskView = false;
        _memoryView = false;
        _abilityView = false;
        final dream = _pendingDream == selected.id;
        if (dream) _pendingDream = null;
        _lastMessage = dream
            ? null
            : messages.where((m) => m.role == 'user').lastOrNull?.text;
        _reply =
            messages.where((m) => m.role == 'assistant').lastOrNull?.text ??
            tr("新对话开始啦，想聊什么？");
        _writeComposer(_sessionDrafts[selected.id] ?? '');
        // Restored together with the text, so the chips match the draft they belong to.
        _quotes
          ..clear()
          ..addAll(_sessionQuotes[selected.id] ?? []);
        _historyError = null;
      });
      await _loadHistory(loadMessages: false);
      // 刚把这段会话打开，后端已经把它记成已读，角标得跟着减。
      unawaited(_refreshUnread());
      _scrollToLatest();
    } catch (_) {
      if (mounted) setState(() => _historyError = tr("这段会话暂时没打开，请重试。"));
    } finally {
      if (mounted) setState(() => _historyLoading = false);
    }
  }

  Future<void> _deleteSession(CompanionSession session) async {
    // 忙的时候只拦「删当前这条」：删旁支只是把它从列表里拿掉，不碰正在跑的那一轮。
    // 同理，历史正在装载也只拦「删当前这条」：把旁支从列表里拿掉并不读历史，
    // 没有理由让它跟着一起被静默丢掉——点了没动静最难排查。
    final deletingSelected = _selectedSession == session.id;
    if (session.isDefault) {
      // 主会话删除会影响它在列表里的位置身份，不能删；静默返回的话用户只看到没反应。
      _toast(tr("默认会话不能删。"));
      return;
    }
    if (deletingSelected && (_historyLoading || _busy || _harness.backgroundBusy)) {
      _toast(
        _busy || _harness.backgroundBusy
            ? tr("正在工作，等这一轮结束再删。")
            : tr("正在载入，稍等一下再删。"),
      );
      return;
    }
    ++_historyRevision;
    // 先登记再发请求：删除还在路上时，一次早出发的刷新可能把行还在的旧快照交回来，
    // 不先记下来，那一行就会先消失再冒出来——「删了又出来了」。
    _deletedSessions.add(session.id);
    // 撤销后再次点开，不能和删除前的点击合成一次双击。
    if (_lastRowTap?.id == session.id) _lastRowTap = null;
    setState(() => _historyLoading = true);
    try {
      final confirmed = await _harness.deleteSession(session.id);
      if (!mounted) return;
      _sessionDrafts.remove(session.id);
      _sessionQuotes.remove(session.id);
      if (!deletingSelected) {
        // 删的不是当前这段：拿后端确认过的列表直接覆盖。
        //
        // 这里不能只把本地那一行刨掉：删除是异步的，期间另一次刷新可能已经带着
        // 它出发了，等它回来就又把行写回侧栏——界面上就是「删了又出来了」。
        // 后端回的那份列表就是删完之后的真实状态，以它为准。
        setState(() {
          _sessions =
              confirmed?.sessions ??
              [
                for (final each in _sessions)
                  if (each.id != session.id) each,
              ];
        });
        // 提示只是告知，不能拖住列表刷新：它一出错就会把上面的 setState
        // 的效果吞进 catch，屏幕上就是「删了没反应」。
        try {
          _showDeletedSnack(session);
        } catch (_) {}
        return;
      }
      await _harness.leaveDetail();
      _viewingTask = false;
      _conversation = null;
      _returnToAbility = false;
      _abilityFromSettings = false;
      _detailTitle = null;
      _clearComposer();
      _taskView = false;
      _memoryView = false;
      _abilityView = false;
      await _loadHistory();
      if (!mounted) return;
      setState(() {
        _lastMessage = _thread.where((m) => m.role == 'user').lastOrNull?.text;
        _reply =
            _thread.where((m) => m.role == 'assistant').lastOrNull?.text ??
            _harness.initialReply;
      });
      _showDeletedSnack(session);
    } catch (_) {
      // 没删成，那一行还得在。记着的不算数。
      _deletedSessions.remove(session.id);
      if (mounted) setState(() => _historyError = tr("这段会话没能删除，请重试。"));
    } finally {
      if (mounted) setState(() => _historyLoading = false);
    }
  }

  void _showDeletedSnack(CompanionSession session) {
    _toast(
      tr("会话已隐藏；图片仍在本地，要真正清理请用「清除本会话的图片」。"),
      action: SnackBarAction(
        label: tr("撤销"),
        onPressed: () => _restoreSession(session.id),
      ),
    );
  }

  Future<void> _restoreSession(String id) async {
    if (_busy || _historyLoading || _harness.backgroundBusy) return;
    // Same guard as _selectSession/_deleteSession: an in-flight history load must
    // not be allowed to overwrite the list that is about to be restored.
    ++_historyRevision;
    setState(() => _historyLoading = true);
    try {
      await _harness.restoreSession(id);
      _deletedSessions.remove(id);
      await _loadHistory(loadMessages: false);
    } catch (_) {
      if (mounted) setState(() => _historyError = tr("这段会话没能恢复，请重试。"));
    } finally {
      if (mounted) setState(() => _historyLoading = false);
    }
  }

  /// 标题命中在本地算：这份列表就在手里，而且是刚改过名的那份，不必等磁盘。
  List<CompanionSearchHit> get _localTitleHits {
    final query = _searchQuery.toLowerCase();
    if (query.isEmpty) return const [];
    return [
      for (final session in _sessions)
        if (session.title.toLowerCase().contains(query))
          CompanionSearchHit(
            sessionId: session.id,
            title: session.title,
            kind: session.kind,
          ),
    ];
  }

  List<CompanionSearchHit> get _searchHits => [
    ..._localTitleHits,
    ..._searchResult.hits,
  ];

  void _toggleSearch() {
    if (_searchOpen) {
      _closeSearch();
      return;
    }
    setState(() => _searchOpen = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _searchFocus.requestFocus();
    });
  }

  void _closeSearch() {
    _searchTimer?.cancel();
    _searchController.clear();
    setState(() {
      _searchOpen = false;
      _searchQuery = '';
      _searchResult = CompanionSearchResult.empty;
      _searching = false;
    });
  }

  void _onSearchChanged(String value) {
    _searchTimer?.cancel();
    final query = value.trim();
    setState(() {
      _searchQuery = query;
      _searching = query.isNotEmpty;
      if (query.isEmpty) _searchResult = CompanionSearchResult.empty;
    });
    if (query.isEmpty) return;
    // 防抖：边打字边扫磁盘，每个字都扫一遍是浪费，人也不会看得更快。
    _searchTimer = Timer(
      const Duration(milliseconds: 200),
      () => _runSearch(query),
    );
  }

  Future<void> _runSearch(String query) async {
    final epoch = ++_searchEpoch;
    try {
      final result = await _harness.searchSessions(query);
      // 慢扫回来时人可能已经改了字：只认最后一次，别把旧结果盖上去。
      if (!mounted || epoch != _searchEpoch) return;
      setState(() {
        _searchResult = result;
        _searching = false;
      });
    } catch (_) {
      if (!mounted || epoch != _searchEpoch) return;
      setState(() {
        _searchResult = CompanionSearchResult.empty;
        _searching = false;
      });
    }
  }

  /// 空间那一组。列表里有几个就摆几行；折叠时只留标题行。
  Widget _spacesSection(BuildContext context) {
    final colors = PupuColors.of(context);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 6),
          child: Row(
            children: [
              Expanded(
                child: InkWell(
                  borderRadius: BorderRadius.circular(6),
                  onTap: () =>
                      _setSidebarSection('spaces', !_spacesCollapsed),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 2,
                    ),
                    child: Row(
                      children: [
                        PupuIcon(
                          _spacesCollapsed
                              ? PupuSymbol.chevronRight
                              : PupuSymbol.chevronDown,
                          size: 12,
                        ),
                        const SizedBox(width: 6),
                        Text(tr("空间"), style: PupuType.caption(context)),
                      ],
                    ),
                  ),
                ),
              ),
              Tooltip(
                message: tr("导入空间"),
                child: InkWell(
                  borderRadius: BorderRadius.circular(6),
                  onTap: _importSpace,
                  child: Padding(
                    padding: const EdgeInsets.all(4),
                    child: PupuIcon(PupuSymbol.plus, size: 15, color: colors.muted),
                  ),
                ),
              ),
            ],
          ),
        ),
        if (!_spacesCollapsed)
          // 空状态不进 Flexible：进去就会拿到剩余高度，再被 Align 垂直居中，
          // 那一行提示会飘到侧栏中间去，和标题隔一大片空白。
          if (_spaces.isEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 14, 10),
              child: Text(
                tr("还没有空间，导入一个网页即可"),
                // 它是标题下面的一句说明，不是正文：比 caption 再淡一点就够，
                // 原来用 hint 比旁边的「空间」标题还大。
                style: PupuType.caption(context),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            )
          else
            Flexible(
              fit: FlexFit.loose,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 240),
                child: ListView.builder(
                  shrinkWrap: true,
                  physics: const ClampingScrollPhysics(),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  itemCount: _spaces.length,
                  itemBuilder: (_, index) => _spaceTile(_spaces[index]),
                ),
              ),
            ),
      ],
    );
  }

  Widget _spaceTile(CompanionSpace space) {
    final colors = PupuColors.of(context);
    final renaming = _renamingSpace == space.id;
    return Listener(
      // 用 Listener 而不是 GestureDetector(onSecondaryTapDown)：
      // 这一行底层是 ListTile，里面有个 InkWell。InkWell 虽然不处理右键，
      // 但它会参与手势竞技场，外层 GestureDetector 的 secondary 手势常常抢不到，
      // 结果是右键没反应——之前在会话那边能用，是因为那边不是 ListTile。
      // Listener 拿的是原始指针事件，不参与竞技场，鼠标右键一定能过来。
      onPointerDown: (event) {
        if (event.buttons == kSecondaryMouseButton) {
          unawaited(_showSpaceMenu(space, event.position));
        }
      },
      child: PupuNavigationTile(
        leading: PupuIcon(
          space.icon.isEmpty ? PupuSymbol.grid : projectSymbol(space.icon),
          size: 16,
          color: colors.secondary,
        ),
        title: renaming
            ? TextField(
                controller: _spaceRenameController,
                autofocus: true,
                style: PupuType.label(context),
                decoration: const InputDecoration(
                  isDense: true,
                  border: InputBorder.none,
                  contentPadding: EdgeInsets.zero,
                ),
                onSubmitted: (_) => unawaited(_commitSpaceRename(space)),
                onTapOutside: (_) => unawaited(_commitSpaceRename(space)),
              )
            : Row(
                children: [
                  Flexible(
                    child: Text(
                      space.title,
                      style: PupuType.label(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  // 和会话一样：钉住了就一直在最前面，不留标记的话，
                  // 用户看不出这行是钉上去的。
                  if (space.pinned) ...[
                    const SizedBox(width: 6),
                    Text(
                      tr("置顶"),
                      style: TextStyle(fontSize: 10, color: colors.muted),
                    ),
                  ],
                  // 内容变过了。点开这个空间就熄灭——不是点一下这行，
                  // 是真的进去看过了才算，否则只是“知道了有变化”而已。
                  if (space.updated && !renaming) ...[
                    const SizedBox(width: 6),
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: colors.error,
                        shape: BoxShape.circle,
                      ),
                    ),
                  ],
                ],
              ),
        onTap: renaming ? null : () => _tapSpace(space),
      ),
    );
  }

  void _tapSpace(CompanionSpace space) {
    final now = DateTime.now();
    final previous = _lastSpaceTap;
    _lastSpaceTap = (at: now, id: space.id);
    // 只看「同一行 + 400ms 内」。第一下正常打开，第二下进编辑。
    if (previous != null &&
        previous.id == space.id &&
        now.difference(previous.at) < const Duration(milliseconds: 400)) {
      _lastSpaceTap = null;
      _beginSpaceRename(space);
      return;
    }
    _openSpace(space);
  }

  void _beginSpaceRename(CompanionSpace space) {
    setState(() {
      _renamingSpace = space.id;
      _spaceRenameController.text = space.title;
      _spaceRenameController.selection = TextSelection(
        baseOffset: 0,
        extentOffset: space.title.length,
      );
    });
  }

  Future<void> _commitSpaceRename(CompanionSpace space) async {
    if (_renamingSpace != space.id) return;
    final title = _spaceRenameController.text.replaceAll(RegExp(r'\s+'), ' ').trim();
    setState(() => _renamingSpace = null);
    if (title.isEmpty || title == space.title) return;
    try {
      await _harness.renameSpace(space.id, title);
      if (!mounted) return;
      await _loadSpaces();
    } catch (_) {
      if (!mounted) return;
      _toast(tr("这个名字没改成，请重试。"));
    }
  }

  Future<void> _showSpaceMenu(CompanionSpace space, Offset at) async {
    final choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromLTRB(at.dx, at.dy, at.dx, at.dy),
      items: [
        PopupMenuItem(
          value: 'pin',
          child: Text(space.pinned ? tr("取消置顶") : tr("置顶")),
        ),
        const PopupMenuDivider(),
        // 改名和换图标都在这里：跟项目一致，不用先打开它再去别处找。
        PopupMenuItem(value: 'rename', child: Text(tr("重命名"))),
        PopupMenuItem(value: 'icon', child: Text(tr("换图标"))),
        const PopupMenuDivider(),
        PopupMenuItem(value: 'remove', child: Text(tr("从空间里移除"))),
      ],
    );
    if (!mounted || choice == null) return;
    if (choice == 'rename') {
      _beginSpaceRename(space);
      return;
    }
    if (choice == 'icon') {
      await _pickSpaceIcon(space);
      return;
    }
    if (choice == 'pin') {
      // 工作的时候用不了：后端那条队列被当前这一轮占着，
      // 请求会排到它后面，界面上就是点了没反应。先直说。
      if (_working) {
        _toast(tr("正在工作，等这一轮结束再改置顶。"));
        return;
      }
      // 之前没看返回值：基类默认实现是直接 return false，
      // 一旦实际实例没 override，右键点了就什么都没发生，也没有任何提示。
      try {
        final ok = await _harness.setSpacePinned(space.id, !space.pinned);
        if (!mounted) return;
        if (!ok) {
          _toast(tr("没置顶成功，请重试。"));
          return;
        }
        await _loadSpaces();
      } catch (_) {
        if (mounted) _toast(tr("没置顶成功，请重试。"));
      }
      return;
    }
    if (choice == 'remove') await _removeSpace(space);
  }

  /// 选一个侧栏图标。和项目的选择器同一套 id、同一种选中表现，
  /// 两个地方看到的可选范围应该是一样的。
  Future<void> _pickSpaceIcon(CompanionSpace space) async {
    final current = space.icon.isEmpty ? defaultProjectIcon : space.icon;
    final picked = await showDialog<String>(
      context: context,
      builder: (dialogContext) {
        var selected = current;
        return StatefulBuilder(
          builder: (dialogContext, setDialogState) {
            final colors = PupuColors.of(dialogContext);
            return AlertDialog(
              title: Text(tr("换图标"), style: PupuType.label(dialogContext)),
              content: SizedBox(
                width: 300,
                child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final id in projectIconIds)
                      MouseRegion(
                        cursor: SystemMouseCursors.click,
                        child: GestureDetector(
                          onTap: () => setDialogState(() => selected = id),
                          child: Container(
                            width: 34,
                            height: 34,
                            decoration: BoxDecoration(
                              color: selected == id
                                  ? colors.selected
                                  : Colors.transparent,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Center(
                              child: PupuIcon(
                                projectSymbol(id),
                                size: 18,
                                color: selected == id
                                    ? colors.text
                                    : colors.secondary,
                              ),
                            ),
                          ),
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
                TextButton(
                  onPressed: () => Navigator.of(dialogContext).pop(selected),
                  child: Text(tr("保存")),
                ),
              ],
            );
          },
        );
      },
    );
    if (picked == null || picked == current) return;
    try {
      final ok = await _harness.setSpaceIcon(space.id, picked);
      if (!mounted) return;
      if (!ok) {
        _toast(tr("图标没换成，请重试。"));
        return;
      }
      await _loadSpaces();
    } catch (_) {
      if (mounted) _toast(tr("图标没换成，请重试。"));
    }
  }

  /// 在访达里打开这个空间所在的目录。
  ///
  /// 目录已经不在了不弹系统的原始报错：直接说人话，用户还能重新导入或自己建。
  Future<void> _openSpaceFolder(CompanionSpace space) async {
    try {
      await _desktop.invokeMethod<void>('openSpaceFolder', {'path': space.path});
    } on MissingPluginException {
      _toast(tr("这个版本不支持打开文件夹。"));
    } catch (_) {
      if (mounted) _toast(tr("没能打开这个目录，可能在访达里被移走了。"));
    }
  }

  Future<void> _removeSpace(CompanionSpace space) async {
    // 三个选择：取消 / 只从侧栏移除 / 连本地文件一起删。
    //
    // 以前只有一个“移除”（不动目录），是对的默认值，但用户想清掉整个看板时
    // 还得自己去访达找那个目录。两个动作都提供，默认不碰他的文件。
    final choice = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr("把这个空间从侧栏移除？")),
        content: Text(
          tr("目录：{0}\n\n只移除不会动里面的文件；也可以连目录一起移到废纸篓（能从废纸篓找回来）。", [space.path]),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, 'cancel'),
            child: Text(tr("取消")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, 'unregister'),
            child: Text(tr("只移除")),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, 'trash'),
            child: Text(tr("连本地文件一起删")),
          ),
        ],
      ),
    );
    if (choice == null || choice == 'cancel') return;
    final ok = await _harness.removeSpace(space.id);
    if (!mounted) return;
    if (!ok) {
      _toast(tr("没移除成功，请重试。"));
      return;
    }
    setState(() => _closeSpaceTab(space.id));
    await _loadSpaces();
    if (choice != 'trash') return;
    // 注册已经解除，再删目录。目录删失败不回退注册——它已经不在了，
    // 没必要为一个删不掉的目录把一个用户不需要的空间塞回侧栏。
    try {
      final trashed = await _desktop.invokeMethod<bool>('trashSpaceFolder', {'path': space.path});
      if (!mounted) return;
      if (trashed == true) {
        _toast(tr("已经从侧栏移除，目录也放进废纸篓了。"));
      } else {
        _toast(tr("已经从侧栏移除，但没能把目录移到废纸篓。"));
      }
    } catch (error) {
      if (mounted) _toast(tr("已经从侧栏移除，但目录没删掉：{0}", [error]));
    }
  }

  /// 空间页面的消息入口。
  ///
  /// 只认白名单里的 kind：页面能说的话很有限，宿主不会把它当指令执行。
  /// 现在的白名单只有「报一声在」和「请求刷新」，别的直接丢掉。
  Future<void> _onSpaceMessage(MethodCall call) async {
    // 独立窗口关掉了：内嵌那一侧可以恢复自己渲染了。
    if (call.method == 'spaceWindowClosed') {
      final id = (call.arguments as Map?)?['spaceId'] as String? ?? '';
      if (id.isNotEmpty && mounted) setState(() => _detachedSpaces.remove(id));
      return;
    }
    if (call.method != 'spaceMessage') return;
    final args = call.arguments as Map?;
    final spaceId = args?['spaceId'] as String? ?? '';
    final payload = args?['payload'];
    if (spaceId.isEmpty || payload is! Map) return;
    final kind = payload['kind'] as String? ?? '';
    switch (kind) {
      case 'pupu-space/ping':
        // 页面只是报一声在，不用回。
        break;
      // 页面把「我现在是什么状态」推上来。存住，下一条消息带上；
      // 是资料不是指令，模型会读到，但不能靠它触发动作。
      case 'pupu-space/context':
        final context = payload['context'];
        if (context is! Map) return;
        final space = _spaces.where((item) => item.id == spaceId).firstOrNull;
        _harness.setSpaceContext({
          'spaceId': spaceId,
          'title': space?.title ?? '',
          'state': Map<String, dynamic>.from(context),
        });
      case 'pupu-space/refresh':
        if (_activeSpace?.id == spaceId) _reloadActiveSpace();
      case 'pupu-space/run_task':
        // 页面只能触发它自己声明过的任务。白名单在空间的 pupu.json 里，
        // 不在页面手里——拿一个任务 id 不能就让它跑起来。
        final taskId = payload['taskId'] as String? ?? '';
        final space = _activeSpace;
        if (space == null || space.id != spaceId) return;
        if (!space.tasks.contains(taskId)) {
          return;
        }
        await _triggerTask(taskId);
      default:
        // 不认识的 kind 静默丢弃：页面不是可信来源，不能靠它触发动作。
        break;
    }
  }

  Future<void> _triggerTask(String taskId) async {
    try {
      await _harness.taskAction('trigger', taskId: taskId);
    } catch (_) {
      if (mounted) _toast(tr("这次没能触发，稍后再试。"));
    }
  }

  Future<void> _importSpace() async {
    try {
      final picked = await _desktop.invokeMethod<String>('pickSpaceFolder');
      if (!mounted || picked == null || picked.isEmpty) return;
      final result = await _harness.addSpace(path: picked);
      if (!mounted) return;
      if (result['ok'] != true) {
        _toast(_spaceImportError(result));
        return;
      }
      await _loadSpaces();
    } on MissingPluginException {
      _toast(tr("这个版本不支持导入空间。"));
    } catch (_) {
      _toast(tr("导入失败，稍后再试。"));
    }
  }

  String _spaceImportError(Map<String, dynamic> result) {
    switch (result['error']) {
      case 'NOT_FOUND':
        return tr("这个目录不存在。");
      case 'NOT_DIR':
        return tr("要选一个目录，不是单个文件。");
      case 'NO_ENTRY':
        return tr("目录里没有 index.html，导入后会是空白。");
      case 'DUPLICATE':
        return tr("这个目录已经在空间里了。");
      default:
        return tr("导入失败，稍后再试。");
    }
  }

  /// 打开一个空间：已经开着就切过去，不重复开。
  ///
  /// 同一个空间开两个 tab 没有意义：它们共享同一份 localStorage 和同一批文件，
  /// 改动会互相看到，但用户以为它们是两个页面。
  void _openSpaceTab(String spaceId) {
    final existing = _spaceTabs.indexOf(spaceId);
    if (existing >= 0) {
      _spaceTabIndex = existing;
      return;
    }
    _spaceTabs.add(spaceId);
    _spaceTabIndex = _spaceTabs.length - 1;
    unawaited(_loadSpaceSchedule(spaceId));
  }

  /// 哪些空间已经在独立窗口里开着。
  ///
  /// 两边同时显示是不行的：两个 WKWebView 即使共用同一个 dataStore，localStorage
  /// 也各自在内存里缓一份，写一边另一边不会跟着变。与其让用户对着两个不一致的
  /// 界面猜哪个是对的，不如只留一个地方看。
  final Set<String> _detachedSpaces = {};

  /// 把这个空间拆出去，单独一个窗口看。
  ///
  /// 数据是同一份：新窗口里也是同一个 spaceId 当源、同一个存储，所以 localStorage
  /// 就是同一个。改了待办，切回聊天窗口刷新就能看到——它本来就是一个空间，
  /// 只是换了个地方看。
  Future<void> _openSpaceInWindow(CompanionSpace space) async {
    try {
      final opened = await _desktop.invokeMethod<bool>('openSpaceWindow', {
        'spaceId': space.id,
        'path': space.path,
        'title': space.title,
      });
      if (opened == true && mounted) {
        setState(() => _detachedSpaces.add(space.id));
      }
    } catch (_) {
      if (mounted) _toast(tr("这个窗口没能打开，稍后再试。"));
    }
  }

  /// 空间关联的定时任务，描成“每天 09:00”这种。
  ///
  /// 这些 id 来自空间自己的 pupu.json（`tasks` 白名单），页面上原来完全看不到——
  /// 用户只能猜它到底什么时候会自己更新。拿不到就算了，界面不空着也不报错。
  final Map<String, String> _spaceSchedules = {};
  final Set<String> _spaceScheduleLoading = {};

  Future<void> _loadSpaceSchedule(String spaceId) async {
    if (!_spaceScheduleLoading.add(spaceId)) return;
    try {
      final space = _spaces.where((item) => item.id == spaceId).firstOrNull;
      if (space == null || space.tasks.isEmpty) {
        if (mounted) setState(() => _spaceSchedules.remove(spaceId));
        return;
      }
      final page = await _harness.listTasks(offset: 0, limit: 200);
      if (!mounted) return;
      final labels = <String>[];
      for (final id in space.tasks) {
        final task = page.tasks.where((item) => item.id == id).firstOrNull;
        // 白名单里的 id 可能已经不存在了（任务被删）。跳过，不报错。
        if (task == null) continue;
        labels.add(repeatScheduleLabel(task.repeatMinutes, task.dueAt));
      }
      setState(() {
        if (labels.isEmpty) {
          _spaceSchedules.remove(spaceId);
        } else {
          _spaceSchedules[spaceId] = labels.join(' · ');
        }
      });
    } catch (_) {
      // 拉不到就不显示。它是附加信息，不能因为拿不到就打扰用户。
    } finally {
      _spaceScheduleLoading.remove(spaceId);
    }
  }

  /// 关掉一个 tab，并把当前选中挪到相邻那个。
  ///
  /// 关的不是当前 tab 时，只要索引在它后面就左移一位，否则当前选中的会悄悄变成隔壁。
  void _closeSpaceTab(String? spaceId) {
    if (spaceId == null) return;
    final index = _spaceTabs.indexOf(spaceId);
    if (index < 0) return;
    final wasActive = index == _spaceTabIndex;
    _spaceTabs.removeAt(index);
    if (_spaceTabs.isEmpty) {
      _spaceTabIndex = -1;
      return;
    }
    if (index < _spaceTabIndex) _spaceTabIndex -= 1;
    // 关的就是当前那个：切到左边那个；没有左边就停在原位置（现在是右边那个）。
    if (wasActive) _spaceTabIndex = (index - 1).clamp(0, _spaceTabs.length - 1);
    if (_spaceTabIndex >= _spaceTabs.length) _spaceTabIndex = _spaceTabs.length - 1;
  }

  /// 回到聊天：把空间视图收起来，tab 全部留着。
  ///
  /// 用户点「返回」是想去看对话，不是想把手上这个空间关掉——那两个动作以前
  /// 是同一个函数，结果一按返回就丢一个 tab。
  void _backToChat() {
    _spaceTabIndex = -1;
  }

  /// 空间列表变了之后，把已经不存在的 tab 摘掉。
  ///
  /// 不做这一步的话，被移除的空间会留下一个空 tab：标题取不到，页面也加载不出东西。
  void _pruneSpaceTabs() {
    final alive = _spaces.map((item) => item.id).toSet();
    final wasChat = _spaceTabIndex < 0;
    final currentId = !wasChat && _spaceTabIndex < _spaceTabs.length
        ? _spaceTabs[_spaceTabIndex]
        : null;
    _spaceTabs.removeWhere((id) => !alive.contains(id));
    if (_spaceTabs.isEmpty) {
      _spaceTabIndex = -1;
      return;
    }
    // 在看聊天就继续看聊天：刷一下列表不该把人拽回某个空间。
    if (wasChat) {
      _spaceTabIndex = -1;
      return;
    }
    final kept = currentId == null ? -1 : _spaceTabs.indexOf(currentId);
    // 当前那个被移掉了：退到相邻一个，而不是莫名回到第一个。
    _spaceTabIndex = kept >= 0 ? kept : _spaceTabIndex.clamp(0, _spaceTabs.length - 1);
  }

  void _openSpace(CompanionSpace space) {
    setState(() => _openSpaceTab(space.id));
    // touchSpace 会把此刻的内容指纹记下来，下次列表对比从此开始——
    // 它同时负责熄灭红点，所以这里紧接着重读一次列表。
    unawaited(_harness.touchSpace(space.id).then((_) {
      if (mounted) unawaited(_loadSpaces());
    }));
    // 打开时重读一次清单：用户可能刚改过 pupu.json（改了刷新脚本或加了 tasks），
    // 列表里那份是旧的。拿回来再换掉 _activeSpace，页面本身不受影响。
    unawaited(_refreshActiveSpace(space.id));
  }

  Future<void> _refreshActiveSpace(String spaceId) async {
    try {
      await _loadSpaces();
      if (!mounted || _activeSpace?.id != spaceId) return;
      final fresh = _spaces.where((item) => item.id == spaceId).firstOrNull;
      if (fresh != null) setState(() {});
    } catch (_) {
      // 读不到就沿用旧的那份，不影响打开。
    }
  }

  Widget _searchToggle() {
    final colors = PupuColors.of(context);
    return Tooltip(
      message: _searchOpen ? tr("收起搜索") : tr("搜会话"),
      child: InkWell(
        borderRadius: BorderRadius.circular(6),
        onTap: _toggleSearch,
        child: Padding(
          padding: const EdgeInsets.all(4),
          child: PupuIcon(
            _searchOpen ? PupuSymbol.close : PupuSymbol.search,
            size: 15,
            color: _searchOpen ? colors.secondary : colors.muted,
          ),
        ),
      ),
    );
  }

  Widget _searchField() {
    final colors = PupuColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 0, 14, 8),
      child: Container(
        height: 30,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        decoration: BoxDecoration(
          color: colors.hover,
          borderRadius: BorderRadius.circular(8),
        ),
        child: CallbackShortcuts(
          bindings: {
            const SingleActivator(LogicalKeyboardKey.escape): _closeSearch,
          },
          child: Row(
            children: [
              PupuIcon(PupuSymbol.search, size: 13, color: colors.muted),
              const SizedBox(width: 6),
              Expanded(
                child: TextField(
                  key: const ValueKey('session-search'),
                  controller: _searchController,
                  focusNode: _searchFocus,
                  onChanged: _onSearchChanged,
                  cursorHeight: 14,
                  style: PupuType.hint(context).copyWith(color: colors.text),
                  decoration: InputDecoration(
                    isDense: true,
                    border: InputBorder.none,
                    hintText: tr("搜标题或内容"),
                    hintStyle: PupuType.hint(context),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _searchResultsList() {
    final colors = PupuColors.of(context);
    final hits = _searchHits;
    if (hits.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(12),
        child: Text(
          _searching ? tr("正在搜索…") : tr("没有找到相关的会话"),
          style: PupuType.hint(context),
        ),
      );
    }
    return ListView.builder(
      // 和侧栏其他列表一致：到头就停，不弹。
      physics: const ClampingScrollPhysics(),
      padding: const EdgeInsets.symmetric(horizontal: 8),
      itemCount: hits.length + (_searchResult.partial ? 1 : 0),
      itemBuilder: (context, index) {
        if (index == hits.length) {
          // 扫到预算用完：还有没看的地方，说一声比装作搜完强。
          return Padding(
            padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
            child: Text(tr("更早的内容还没搜完"), style: PupuType.hint(context)),
          );
        }
        return _searchResultTile(hits[index], colors);
      },
    );
  }

  Widget _searchResultTile(CompanionSearchHit hit, PupuColors colors) {
    CompanionSession? session;
    for (final each in _sessions) {
      if (each.id == hit.sessionId) {
        session = each;
        break;
      }
    }
    final snippet = hit.snippet?.trim() ?? '';
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: session == null
          ? null
          : () {
              // 点了就是要去看那段对话，搜索框留在原地拦着没有意义。
              _closeSearch();
              _tapSession(session!);
            },
      child: Padding(
        padding: const EdgeInsets.fromLTRB(10, 7, 10, 7),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              hit.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: PupuType.label(context),
            ),
            if (snippet.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text(
                  snippet,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: PupuType.hint(context).copyWith(color: colors.muted),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _sessionHistoryTile(CompanionSession session) {
    final hovered = _hoveredSessions.contains(session.id);
    return MouseRegion(
      onEnter: (_) => _hoverSession(session.id, true),
      onExit: (_) => _hoverSession(session.id, false),
      // 右键给这一行自己的菜单：设置页里那些「按会话做事」的入口（项目、图片）
      // 放在它旁边更顺手，也不用先把这条会话打开。
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onSecondaryTapDown: (details) =>
            unawaited(_showSessionMenu(session, details.globalPosition)),
        child: _sessionHistoryTileBody(session, hovered),
      ),
    );
  }

  /// 整行和行内那个小图标的悬停状态算在一起。分开算的话，鼠标从行移到图标上，
  /// 行会说「我走了」，图标自身那一瞬又还没报进来，图标就会闪一下、点击也跟着丢。
  void _hoverSession(String id, bool inside) {
    if (inside) {
      _hoverReset.remove(id)?.cancel();
      if (!_hoveredSessions.contains(id)) {
        setState(() => _hoveredSessions.add(id));
      }
      return;
    }
    _hoverReset.remove(id)?.cancel();
    _hoverReset[id] = Timer(const Duration(milliseconds: 80), () {
      _hoverReset.remove(id);
      if (!mounted) return;
      // 这 80ms 里指针同时落在行和内层图标上时，两处各报一次 enter/exit。
      // 只要期间又有 enter，定时器已经被取消了，走不到这里。
      if (_hoveredSessions.contains(id)) {
        setState(() => _hoveredSessions.remove(id));
      }
    });
  }

  Widget _sessionHistoryTileBody(
    CompanionSession session,
    bool hovered,
  ) => Padding(
    padding: const EdgeInsets.only(bottom: 3),
    child: PupuNavigationTile(
      selected: session.id == (_previewSession?.id ?? _selectedSession),
      enabled: !(_historyLoading && session.id == _selectedSession),
      leading: PupuIcon(
        // 图标是唯一能一眼分清「这行是哪种会话」的线索：渠道会话用渠道的标志，
        // 项目用自己的图标——那一列项目是不同的事，用同一个图标就白摆了。
        sessionSymbol(session),
        // 企微标志细节密，15pt 下糊成一团，给它多 3pt 才认得出；
        // 其余图标保持原尺寸，不然整列都跟着变大。
        size: session.sourceChannel == 'wecom' ? 18 : 15,
        color: PupuColors.of(context).secondary,
      ),
      title: _renamingSession == session.id
          ? TextField(
              controller: _renameController,
              autofocus: true,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w400),
              decoration: const InputDecoration(
                isCollapsed: true,
                filled: false,
                contentPadding: EdgeInsets.zero,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                disabledBorder: InputBorder.none,
              ),
              maxLength: 60,
              buildCounter: (
                _, {
                required currentLength,
                required isFocused,
                required maxLength,
              }) => null,
              onSubmitted: (_) => _commitRename(session),
              onTapOutside: (_) => _commitRename(session),
            )
          : Row(
              children: [
                Flexible(
                  child: Text(
                    session.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w400,
                    ),
                  ),
                ),
                // 项目只是一条会话多一层身份，标识要轻：一个灰标签就够，
                // 不能把行高或缩进弄变。
                if (session.kind == 'project') ...[
                  const SizedBox(width: 6),
                  Text(
                    tr("项目"),
                    style: TextStyle(
                      fontSize: 10,
                      color: PupuColors.of(context).muted,
                    ),
                  ),
                ],
                // 钉住了就一直在最前面，不留标签的话，用户看不出这行是钉上去的。
                if (session.pinned) ...[
                  const SizedBox(width: 6),
                  Text(
                    tr("置顶"),
                    style: TextStyle(
                      fontSize: 10,
                      color: PupuColors.of(context).muted,
                    ),
                  ),
                ],
              ],
            ),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (!session.isDefault)
            // Hidden until the pointer is on the row. Opacity rather than a conditional child:
            // the slot stays reserved, so nothing shifts when the icon appears.
            //
            // Deliberately NOT wrapped in IgnorePointer. Excluding the slot from hit testing while
            // it is invisible also stops the icon's own MouseRegion from ever hearing the pointer
            // arrive, and Flutter will not replay that enter for a pointer that never moved again —
            // so the icon stayed inert and clicks fell through to the row. The row decides whether
            // the tap is allowed instead, via onPressed below.
            AnimatedOpacity(
              opacity: hovered ? 1 : 0,
              duration: const Duration(milliseconds: 120),
              // 图标自带鼠标区域：指针落到图标上时报一次 enter，把这一行钉住，
              // 免得外层收到 onExit 就把整行判成「离开了」。指针真的走开时再交还原位。
              child: MouseRegion(
                onEnter: (_) => _hoverSession(session.id, true),
                onExit: (_) => _hoverSession(session.id, false),
                child: IconButton(
                  tooltip: tr("删除会话"),
                  // 删别的会话跟正在跑的那一轮不相干，不必等它跑完；只有删当前这一条
                  // 会把正在进行的对话从脚下抽走，才需要等。
                  onPressed:
                      !hovered ||
                          (session.id == _selectedSession &&
                              (_historyLoading ||
                                  _busy ||
                                  _harness.backgroundBusy))
                      ? null
                      : () => _deleteSession(session),
                  icon: PupuIcon(
                    PupuSymbol.trash,
                    size: 14,
                    color: PupuColors.of(context).muted,
                  ),
                  visualDensity: VisualDensity.compact,
                  constraints: const BoxConstraints(
                    minWidth: 28,
                    minHeight: 28,
                  ),
                  padding: const EdgeInsets.all(4),
                ),
              ),
            ),
        ],
      ),
      subtitle: session.isDefault
          ? Text(
              tr("默认会话"),
              style: PupuType.caption(context),
            )
          : session.sourceLabel.isNotEmpty
          ? Text(
              // Comes from the backend, which already knows which channel owns this session.
              session.sourceLabel,
              style: PupuType.caption(context),
            )
          : session.kind == 'project'
          ? Text(
              // 项目行第二行放职责：它比目录更能说清“这行是干什么的”。
              session.projectBrief.isNotEmpty
                  ? session.projectBrief
                  : (session.projectRoot.isEmpty
                        ? tr("未绑定目录")
                        : session.projectRoot),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: PupuType.caption(context),
            )
          : null,
      onTap: () => _tapSession(session),
    ),
  );

  Widget _largeWindow() {
    // 侧栏只列聊天会话；任务会话走任务页，不在这里重复一遍。
    // 项目会话排在默认会话后面、普通对话前面：它们是「有名字的长期工作地」，
    // 混在一堆随手开的对话里找不到。
    final ordered = orderSessions([
      for (final each in _sessions)
        if (each.kind != 'task') each,
    ]);
    return Row(
      children: [
        Container(
          width: MediaQuery.sizeOf(context).width < 800 ? 192 : 220,
          decoration: BoxDecoration(
            color: PupuColors.of(context).sidebar,
            border: Border(
              right: BorderSide(color: PupuColors.of(context).border),
            ),
          ),
          child: Material(
            color: Colors.transparent,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 36, 16, 16),
                  child: Row(
                    children: [
                      // 标题旁的静态图标：只保留呼吸和眨眼，不跟情绪、视线、工作态跑。
                      CustomPaint(
                        size: const Size(26, 23),
                        painter: PupuPainter(
                          time: _clock.value * 86400,
                          mood: PupuMood.think,
                          gaze: Offset.zero,
                          press: 0,
                          tint: PupuColors.of(context).text,
                        ),
                      ),
                      const SizedBox(width: 8),
                      PupuWordmark(color: PupuColors.of(context).text),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  child: TextButton.icon(
                    style: TextButton.styleFrom(
                      foregroundColor: PupuColors.of(context).text,
                      alignment: Alignment.centerLeft,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 14,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(8),
                      ),
                    ),
                    onPressed:
                        _busy || _historyLoading || _harness.backgroundBusy
                        ? null
                        : () => _selectSession(null),
                    icon: const PupuIcon(PupuSymbol.compose, size: 17),
                    label: Text(
                      tr("新对话"),
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(14, 24, 14, 6),
                  child: Row(
                    children: [
                      // 点整行都能折起来：箭头只是提示，不是唯一可点的 12px 区域。
                      Expanded(
                        child: InkWell(
                          borderRadius: BorderRadius.circular(6),
                          onTap: () => _setSidebarSection(
                            'sessions',
                            !_sessionsCollapsed,
                          ),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 2,
                            ),
                            child: Row(
                              children: [
                                PupuIcon(
                                  _sessionsCollapsed
                                      ? PupuSymbol.chevronRight
                                      : PupuSymbol.chevronDown,
                                  size: 12,
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  tr("一起聊过的"),
                                  style: PupuType.caption(context),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                      _searchToggle(),
                    ],
                  ),
                ),
                if (_searchOpen) _searchField(),
                if (_historyError != null && !_sessionsCollapsed)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 12, 8),
                    child: PupuHint(
                      _historyError!,
                      tone: PupuTone.error,
                      onRetry: _loadHistory,
                    ),
                  ),
                // 会话列表与空间包在一起：外层 Expanded 占满剩余高度，
                // 内层列表 loose——内容少时它就短，空间自然紧跟上去；
                // 内容多时列表在 Expanded 内滚动，不会被裁掉。
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (!_sessionsCollapsed)
                        Flexible(
                          fit: FlexFit.loose,
                          child: _searchQuery.isNotEmpty
                              ? _searchResultsList()
                              : ListView.builder(
                                  shrinkWrap: true,
                                  // 侧栏是一块固定区域，列表到头就该停住。
                                  // 默认在 macOS 上是弹性物理，能一直往上拖、把内容推离屏幕，
                                  // 看起来像选中了某行之后列表自己跑位。
                                  physics: const ClampingScrollPhysics(),
                                  padding: const EdgeInsets.symmetric(horizontal: 8),
                                  itemCount: ordered.isEmpty ? 1 : ordered.length,
                                  itemBuilder: (_, index) {
                                    if (ordered.isEmpty) {
                                      return Padding(
                                        padding: const EdgeInsets.all(12),
                                        child: Text(
                                          tr("聊起来后，会话会保存在这里。"),
                                          style: PupuType.hint(context),
                                        ),
                                      );
                                    }
                                    return _sessionHistoryTile(ordered[index]);
                                  },
                                ),
                        ),
                      _spacesSection(context),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  child: Column(
                    children: [
                      // 随身连接的摘要摆在这里：不用先点开设置才知道自己连了哪几个渠道。
                      PupuNavigationTile(
                        leading: const PupuIcon(PupuSymbol.phone, size: 17),
                        title: Text(
                          tr("随身连接"),
                          style: PupuType.label(context),
                        ),
                        subtitle: Text(
                          _connectionSummary,
                          style: PupuType.caption(context),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        trailing: const PupuIcon(
                          PupuSymbol.chevronRight,
                          size: 14,
                        ),
                        onTap: () => _openSettings(section: 'connection'),
                      ),
                      PupuNavigationTile(
                        leading: const PupuIcon(
                          PupuSymbol.settings,
                          size: 17,
                        ),
                        title: Text(
                          tr("设置"),
                          style: PupuType.label(context),
                        ),
                        onTap: _openSettings,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: _activeSpace != null
              ? _spaceView(_activeSpace!)
              : Column(
            children: [
              Expanded(
                child: Stack(
                  children: [
                    // 顶部 32pt 空白带双击 = 放大/缩小，跟其他 Mac 窗口一样。
                    // 我们用了 fullSizeContentView，Flutter 的内容盖住了标题栏，
                    // 系统默认的双击到不了，所以自己接一下。
                    Positioned(
                      top: 0,
                      left: 0,
                      right: 0,
                      height: 32,
                      child: GestureDetector(
                        behavior: HitTestBehavior.translucent,
                        onDoubleTap: () =>
                            unawaited(_native('zoomWindow')),
                        child: const SizedBox.expand(),
                      ),
                    ),
                    Positioned.fill(
                      child: Padding(
                        padding: const EdgeInsets.only(top: 32),
                        child: _chatCard(),
                      ),
                    ),
                    // 顶部这条 32pt 空白带本来就是空的（右上角只有两个图标）。
                    // 清单摘要放这里：不占对话高度，也不参与消息滚动。
                    Positioned(
                      top: 4,
                      left: 16,
                      right: 120,
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: _planStrip(),
                      ),
                    ),
                    Positioned(
                      top: 2,
                      right: 16,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (_settings ||
                              _notice != null ||
                              _conversation != null)
                            IconButton(
                              tooltip: tr("返回聊天"),
                              onPressed: _closeOrReturn,
                              icon: const PupuIcon(PupuSymbol.close, size: 16),
                            ),
                          IconButton(
                            tooltip: tr("回到桌面"),
                            onPressed: () => _setExpanded(false),
                            icon: const PupuIcon(PupuSymbol.collapse, size: 16),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// 空间视图：一条窄工具栏 + WKWebView。
  ///
  /// 工具栏是我们套的，不是页面自己画的：刷新、全屏、回到会话这些动作每个空间
  /// 都需要，让每个页面各自实现一遍只会不一致。页面想自己画按钮，调同样的桥就行。
  Widget _spaceView(CompanionSpace space) {
    final colors = PupuColors.of(context);
    return Column(
      children: [
        // 工具栏本身也是窗口顶部，双击同样应该放大/缩小。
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
                onPressed: () => setState(_backToChat),
                icon: const PupuIcon(PupuSymbol.back, size: 16),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: _spaceTabStrip(context),
              ),
              // 只有图标认不出来：用户对着右上角一个旋风不知道它是干什么的。
              // 带文字、带状态，才知道现在能不能点。
              // 不因为「没配刷新脚本」就置灰。灰按钮什么都不说，用户只能猜自己是不是点错了；
              // 能点、点了明确告诉他「这个空间没声明刷新脚本」，才知道下一步该干嘛。
              // （函数内部已经把这种情况兜住了，置灰反而让那段提示永远看不到。）
              TextButton.icon(
                onPressed: _reloadActiveSpace,
                style: TextButton.styleFrom(
                  foregroundColor: colors.secondary,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(8),
                  ),
                ),
                icon: const PupuIcon(PupuSymbol.refresh, size: 15),
                label: Text(tr("立即更新"), style: PupuType.label(context)),
              ),
              const SizedBox(width: 4),
              // 看板是用户自己的文件，就在他电脑上。给一个直接过去的口子，
              // 否则改一行 HTML 还得自己去找那个目录。
              IconButton(
                tooltip: tr("打开所在文件夹"),
                onPressed: () => _openSpaceFolder(space),
                icon: const PupuIcon(PupuSymbol.folder, size: 16),
              ),
              const SizedBox(width: 12),
            ],
          ),
        ),
        ),
        Expanded(
          // 已经在独立窗口里开着：这里不再渲染一份。
          // 两个 WKWebView 即使共用 dataStore，localStorage 也是各自内存一份，
          // 两边会看到不同的内容——不如只给一行提示，把窗口唤到前面。
          child: _detachedSpaces.contains(space.id)
              ? _spaceDetachedNotice(space)
              : AppKitView(
                  // key 里带空间 id：切 tab 时必须换 key，否则 Flutter 认为还是同一个
                  // AppKitView，把旧的原生视图直接复用——页面内容永远停在第一个 tab。
                  // creationParams 只在创建时用一次，不重建就不会重新读。
                  key: ValueKey('space-${space.id}'),
                  viewType: 'pupu/space',
                  creationParams: {'spaceId': space.id, 'path': space.path},
                  creationParamsCodec: const StandardMessageCodec(),
                ),
        ),
      ],
    );
  }

  /// 空间已经拆到独立窗口里时的占位。
  ///
  /// 不渲染页面是故意的：两个 WKWebView 共用 dataStore 时，localStorage 各自在
  /// 内存里缓一份，写一边另一边不会跟着变。只给一行字和一个入口，比给两份互相
  /// 不一致的界面诚实。点一下把那个窗口唤到前面。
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

  /// 空间 tab 条。
  ///
  /// 每个 tab 一个空间；点就切，中键或 × 关。只有一个 tab 时也显示，
  /// 不然用户不知道还能再开：一个突然多出 tab 条的界面比一直有更奇怪。
  Widget _spaceTabStrip(BuildContext context) {
    final colors = PupuColors.of(context);
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      // 不换成 ClampingScrollPhysics：这里是横条，回弹只在能滑的时候出现，
      // 而能滑的时候用户本来就预期能拖动。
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
        onTap: () => setState(() => _spaceTabIndex = index),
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
                      space?.title ?? tr("空间"),
                      style: PupuType.label(context),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    // 它什么时候会自己更新。没配定时任务的空间不占这一行。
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
              // 拆出去单独看。只给当前 tab 开这个位置：每个 tab 都挂一排图标，
              // 整行会变成图标墙。
              if (active && space != null)
                InkWell(
                  onTap: () => unawaited(_openSpaceInWindow(space)),
                  borderRadius: BorderRadius.circular(4),
                  child: Padding(
                    padding: const EdgeInsets.all(3),
                    child: PupuIcon(PupuSymbol.expand, size: 11, color: colors.muted),
                  ),
                ),
              // 关按钮只在当前 tab 上出现：每个 tab 都挂一个 ×，整排看起来像一堆删除按钮。
              if (active)
                InkWell(
                  onTap: () => setState(() => _closeSpaceTab(id)),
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

  /// 工具栏的「刷新」：先重载页面，再把自己交回聊天。
  ///
  /// 不在这里直接开子进程跑脚本：命令授权、沙箱、sandbox/host 选择这些
  /// 已经有一整套在模型那一侧，绕过去就会变成两个不一致的执行路径。
  /// 用户看到的是页面刷新 + 一句带着脚本路径的话，把剩下的事交给同一条链。
  void _reloadActiveSpace() {
    final space = _activeSpace;
    if (space == null) return;
    // 不管有没有刷新脚本，都把这件事交给对话：
    // - 有脚本：知道该跑什么，走命令授权。
    // - 没脚本：模型自己判断——看看这个页面怎么来的、数据从哪取，
    //   能补个脚本就补，不需要（纯静态页）就说不需要。
    // 宿主不做这个判断：它只能看到「refresh 字段是空的」，看不到页面里到底有什么。
    //
    // 也不要在宿主侧重载页面充数：重新加载一遍同一个文件不是「更新」，
    // 用户要的是数字变了，不是页面闪了一下。
    final script = space.refresh;
    // 收起视图去聊天，但 tab 留着：刷新完用户还得回来看结果，
    // 把 tab 关掉等于每次刷新都丢一个工作位置。
    setState(_backToChat);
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

  /// 顶部那行清单摘要。没有清单就什么都不画，和以前完全一样。
  ///
  /// 清单回答的是「现在在做什么」。所以不在跑的时候，两种情况都收起来：
  ///
  /// - 已经全部完成：活儿干完了，别继续占着地方。Claude Code 是在写入时
  ///   就把全勾的清单换成空的，同一个意思。
  /// - 隔了太久：那份清单说的已经不是现在，停在上面的进度看着像卡死。
  ///
  /// 刚中断不久的未完成清单留着，那是「还有事没做完」的提醒。
  Widget _planStrip() {
    final plan = _plan;
    if (plan == null || !plan.shouldShow(working: _working)) {
      return const SizedBox.shrink();
    }
    final current = plan.current;
    final label = plan.completed >= plan.total
        ? tr("清单 {0}/{1} · 全部完成", ['${plan.completed}', '${plan.total}'])
        : current == null
        ? tr("清单 {0}/{1}", ['${plan.completed}', '${plan.total}'])
        : tr("清单 {0}/{1} · {2}", [
            '${plan.completed}',
            '${plan.total}',
            current.step,
          ]);
    return TextButton(
      onPressed: _showPlan,
      style: TextButton.styleFrom(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        minimumSize: Size.zero,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        foregroundColor: PupuColors.of(context).secondary,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
      ),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: PupuType.caption(context),
      ),
    );
  }

  Future<void> _showPlan() async {
    final plan = _plan;
    if (plan == null || plan.steps.isEmpty) return;
    await showDialog<void>(
      context: context,
      builder: (context) => _PlanDialog(plan: plan),
    );
  }

  Widget _messageBody() {
    if (_abilityView) {
      return AbilityCenter(
        harness: _harness,
        onManage: (target) {
          if (target == 'memory') {
            _openMemoryPage();
          } else if (target == 'tasks') {
            unawaited(_openTaskPage());
          } else {
            final section = target.startsWith('permissions:')
                ? target.split(':').last
                : 'operations';
            unawaited(_openSettings(section: section));
          }
          _returnToAbility = true;
        },
      );
    }
    if (_settings) {
      return PupuSettings(
        harness: _harness,
        scrollStorageKey: PageStorageKey(
          'pupu-settings-${_settingsSection ?? 'general'}',
        ),
        folderSectionKey: _folderSettingsKey,
        commandSectionKey: _commandSettingsKey,
        operationSectionKey: _operationSettingsKey,
        connectionSectionKey: _connectionSettingsKey,
        expandAdvanced: _settingsSection != null,
        displayMode: _displayMode,
        onDisplayMode: _changeDisplayMode,
        themeMode: _themeModeValue,
        onThemeMode: _changeThemeMode,
        locale: PupuThemeScope.maybeOf(context)?.locale ?? 'system',
        onLocale: _changeLocale,
        notifications: _notificationsEnabled,
        onNotifications: _setNotifications,
        closeAction: _closeAction,
        onCloseAction: _setCloseAction,
        dockIcon: _dockIcon,
        onDockIcon: _setDockIcon,
        showReasoning: _showReasoning,
        onShowReasoning: (value) => unawaited(_setShowReasoning(value)),
        channelStatus: _channelStatus,
        channelBusy: _channelBusy,
        channelError: _channelError,
        onWeixin: _harness.weixin,
        onChannelConnect: _connectChannel,
        onChannelDisconnect: _disconnectChannel,
        onChannelRefresh: () => unawaited(_loadChannels()),
        // 宿主会先弹一个说清楚用途的对话框，点「去授权」才叫系统授权框。
        // 直接叫系统框的话，用户只看到一个陌生的应用名和一句“想要控制此电脑”。
        onRequestScreenPermission: () => unawaited(_native('desktopPermissionHelp', {
          'requestId': 'settings-permission-${DateTime.now().microsecondsSinceEpoch}',
        })),
        shortcut: _voiceShortcut,
        longPress: _longPressVoice,
        onShortcut: (value) => _saveVoiceSettings(shortcut: value),
        onLongPress: (value) => _saveVoiceSettings(longPress: value),
        onAction: _settingsAction,
        folders: _folders,
        foldersBusy: _foldersBusy,
        foldersError: _foldersError,
        onReloadFolders: _loadFolders,
        onAddFolders: () => _changeFolders(),
        onRemoveFolder: (path) => _changeFolders(remove: path),
        onKeyboardSettings: () => _native('openSpeechSettings'),
        onClearAttachments: _clearActiveAttachments,
        projectSession: _activeSession,
        projectSessions: [
          for (final each in _sessions)
            if (each.kind == 'project') each,
        ],
        onOpenProject: (session) => unawaited(_selectSession(session)),
        onSetProject:
            ({
              required String root,
              required String brief,
              required String icon,
            }) {
              final session = _activeSession;
              if (session == null) return Future<void>.value();
              return _setProject(session, root: root, brief: brief, icon: icon);
            },
        onClearProject: () {
          final session = _activeSession;
          if (session != null) unawaited(_clearProject(session));
        },
        onPickProjectFolder: _harness.pickFolder,
        trustedOperations: _trustedOperations,
        onRevokeOperationTrust: _revokeOperationTrust,
        trustedCommandFolders: _commandTrustedFolders,
        onRevokeCommandTrust: _revokeCommandTrust,
      );
    }
    if (_memoryView && _conversation != null) {
      return MemoryPage(harness: _harness);
    }
    if ((_taskView || _memoryView || _abilityView) && _conversation != null) {
      return SingleChildScrollView(
        key: const ValueKey('task-page-scroll'),
        child: _taskPageBody(),
      );
    }
    // A collaboration turn is live even though this app never sent a request for it,
    // so "live" covers both states; otherwise the card keeps showing the old reply.
    final live = _previewSession == null && (_busy || _collaborationBusy);
    final visibleThread = _previewSession == null ? _thread : _previewMessages;
    // 小窗只显示最近一轮，但卡片是这一轮里等人回答的东西：藏起来就等于没问。
    // 只取最后一张还没人答的卡，不在小窗堆历史。
    final compactChoice = pendingChoice(
      visibleThread,
      answered: (id) => _choicesMade.containsKey(id),
    );
    final liveText = _expanded
        ? _partial
        : [..._turnMessages, if (_partial.isNotEmpty) _partial].join('\n\n');
    final current =
        _notice?.text ??
        (live
            ? (liveText.isEmpty
                  ? (_harness.sensitiveInput ? tr("我正在验证连接…") : tr("唔，让我想一下…"))
                  : liveText)
            : _reply);
    final thinking =
        live &&
        _partial.isEmpty &&
        _notice == null &&
        _think == null &&
        (_expanded || _turnMessages.isEmpty);
    if (_expanded &&
        _conversation == null &&
        _notice == null &&
        (_previewSession != null || _thread.isNotEmpty)) {
      final messages = [
        ...visibleThread,
        if (live)
          CompanionMessage('assistant', current,
              reasoning: _reasoningText.isEmpty ? null : _reasoningText),
      ];
      // 多出来的一行在最上面（倒序列表里索引最大的那一头），只在一段历史被留在后端时出现。
      final earlier = _hasEarlierMessages;
      // 三思的状态行占最底那一行（倒序索引 0），第三轮开始吐字时它就被换掉了。
      final thinkStep = _think;
      // 底部这几行状态不占消息的位置：分身排在最先（最靠下），三思在它上面。
      final helperTasks = _helperTasks;
      final helperRow = helperTasks.isEmpty ? 0 : 1;
      final thinkRow = thinkStep == null ? 0 : 1;
      final extra = helperRow + thinkRow;
      return ListView.builder(
        controller: _threadScroll,
        reverse: true,
        itemCount: messages.length + (earlier ? 1 : 0) + extra,
        itemBuilder: (_, index) {
          if (index < extra) {
            if (helperRow == 1 && index == 0) return _helperRow(helperTasks);
            return _thinkStatusRow(thinkStep!);
          }
          final row = index - extra;
          if (earlier && row == messages.length) return _earlierRow();
          final message = messages[messages.length - 1 - row];
          final user = message.role == 'user';
          return Padding(
            // The copy row already reserves 20 logical pixels below the text.
            padding: EdgeInsets.only(bottom: _expanded ? 12 : 6),
            child: Align(
              alignment: user ? Alignment.centerRight : Alignment.centerLeft,
              child: _MessageMeta(
                message: message,
                rightAligned: user,
                child: Column(
                  crossAxisAlignment: user
                      ? CrossAxisAlignment.end
                      : CrossAxisAlignment.start,
                  children: [
                    // 只认这两个：将来的标记要是写了别的值，宁可什么都不显示，
                    // 也不能一律当成「计划」贴着——那是句错话。
                    if (user &&
                        (message.mode == 'plan' || message.mode == 'think'))
                      _modeBadge(context, message.mode!),
                    Text(
                      user ? tr("你") : 'Pupu',
                      style: PupuType.caption(context).copyWith(
                        fontWeight: FontWeight.w500,
                        color: PupuColors.of(context).secondary,
                      ),
                    ),
                    const SizedBox(height: 4),
                    // 思考链放在答案上面，默认收着：它是过程，不是结论。
                    //
                    // 这里一定要看开关：历史消息里的 reasoning 是落盘过的，
                    // 关掉开关不会把已经存下的内容删掉。以前这里不判断，
                    // 结果就是「关了还看得到」，开关形同虚设。
                    if (_showReasoning &&
                        !user &&
                        message.reasoning != null &&
                        message.reasoning!.isNotEmpty)
                      _reasoningBlock(context, message.reasoning!),
                    // 发过的图要在对话里看得见。以前只显示文字，历史里回看时
                    // 根本不知道当时发过图——发了什么和看到了什么是两回事。
                    if (message.hasImages)
                      for (final image in message.images)
                        CompanionImage(
                          sessionId: _activeSessionId ?? '',
                          messageId: message.id ?? '',
                          index: image.index,
                          initialBytes: image.bytes,
                          onOpen: _openImage,
                        ),
                    if (user)
                      Container(
                        constraints: const BoxConstraints(maxWidth: 600),
                        decoration: BoxDecoration(
                          color: PupuColors.of(context).panel,
                          borderRadius: BorderRadius.circular(16),
                        ),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        child: SelectableText(
                          message.text,
                          style: PupuType.chat(context),
                        ),
                      )
                    else if (message.choice != null)
                      ChoiceCard(
                        choice: message.choice!,
                        onSelect: _working
                            ? null
                            : (option) => _chooseOption(message, option),
                        resolvedLabel: _choicesMade[message.id],
                        disabled: _working,
                      )
                    else if (thinking && index == 0)
                      ThinkingIndicator(
                        verifying: _harness.sensitiveInput,
                        since: _turnStartedAt,
                      )
                    else
                      MessageMarkdown(
                        data: message.text,
                        onOpenLink: _openPupuLink,
                        onQuote: _addQuote,
                      ),
                    // 表情挂在用户消息下方：不占一条消息、不配文字，就一个 emoji。
                    // 它表示「看到了」，所以和这句话贴在一起，而不是另起一条 Pupu 气泡。
                    // 右边缩进跟着气泡的内边距走，不然它会顶在气泡外沿，看着像浮在旁边。
                    if (user && message.react != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 2, right: 10),
                        child: Text(
                          message.react!.emoji,
                          style: const TextStyle(fontSize: 18),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          );
        },
      );
    }
    return SingleChildScrollView(
      key: const ValueKey('compact-body'),
      controller: _compactScroll,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_notice != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _notice!.title,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                  ),
                  // 排在后面的被挤掉时要说一声：不说的话，用户只会发现“之前那条
                  // 怎么没了”，以为丢了。它没丢，只是到任务列表里去了。
                  if (_notices.overflowed > 0)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        tr("还有 {0} 条更早的提醒，在任务列表里可以看", [
                          '${_notices.overflowed}',
                        ]),
                        style: PupuType.hint(context),
                      ),
                    ),
                ],
              ),
            ),
          if (_notice == null && _lastMessage != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Tooltip(
                message: _lastMessage!,
                child: SelectableText(
                  tr("你：{0}", [_lastMessage]),
                  style: PupuType.hint(context),
                ),
              ),
            ),
          // 小窗只显示最近一轮，但卡片是这一轮里等人回答的东西：藏起来就等于
          // 没问。只取最后一张还没人答的卡，不在小窗堆历史。
          if (_notice == null && compactChoice != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: ChoiceCard(
                choice: compactChoice.choice!,
                onSelect: _working
                    ? null
                    : (option) => _chooseOption(compactChoice, option),
                resolvedLabel: _choicesMade[compactChoice.id],
                disabled: _working,
              ),
            ),
          if (thinking)
            ThinkingIndicator(
              verifying: _harness.sensitiveInput,
              since: _turnStartedAt,
            )
          else
            MessageMarkdown(
              data: current,
              onOpenLink: _openPupuLink,
              onQuote: _addQuote,
            ),
        ],
      ),
    );
  }

  /// Quick entries that have a structured page open it directly instead of asking the model to
  /// describe the same thing in prose. Everything else still goes through _send.
  /// 可删除的小标签。
  ///
  /// 不用 Material 的 Chip：它的删除按钮画的是 Icons.cancel，属于 Material
  /// 图标字体。那个字体一旦被裁切（--tree-shake-icons 只认我们代码里出现的码点，
  /// 框架内部用的认不到），按钮就变成一个带问号的方框，而代码里看不出任何异常。
  /// 自己画一个，和界面其它图标同一套，不再依赖外部字体。
  Widget _removableChip(
    String text,
    VoidCallback? onRemove, {
    bool failed = false,
  }) {
    final colors = PupuColors.of(context);
    return Container(
      // 测试要找得到哪一条、点得到删除。文本做 key，同一时刻不会有两条一模一样的。
      key: ValueKey('removable-chip:$text'),
      constraints: const BoxConstraints(maxWidth: 320),
      padding: const EdgeInsets.only(left: 9, right: 3, top: 5, bottom: 5),
      decoration: BoxDecoration(
        color: failed ? colors.errorSoft : colors.panel,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 11,
                color: failed ? colors.error : null,
              ),
              maxLines: failed ? 4 : 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          const SizedBox(width: 5),
          if (onRemove == null)
            Padding(
              padding: const EdgeInsets.all(2),
              child: PupuIcon(PupuSymbol.close, size: 13, color: colors.muted),
            )
          else
            InkWell(
              onTap: onRemove,
              borderRadius: BorderRadius.circular(4),
              child: Padding(
                padding: const EdgeInsets.all(2),
                child: PupuIcon(PupuSymbol.close, size: 13, color: colors.muted),
              ),
            ),
        ],
      ),
    );
  }

  void _activateChip(String text) {
    if (text == '计划' || text == '三思') {
      // 这两个都不直接发出去：只给打字框挂一个标签，接下来那句话才是要说的内容。
      // 一次只能挂一个——计划是只看不动手，三思是想三遍再动手，叠起来语义就糊了。
      final plan = text == '计划';
      setState(() {
        final next = plan ? !_planMode : !_tripleThink;
        _planMode = plan && next;
        _tripleThink = !plan && next;
      });
      if (_planMode || _tripleThink) _inputFocus.requestFocus();
      return;
    }
    if (text == '我的能力' || text == '你的能力' || text == '能力中心') {
      _openAbilityCenter();
      return;
    }
    if (text == '查看记忆') {
      _openMemoryPage();
      return;
    }
    if (text == '查看任务') {
      unawaited(_openTaskPage());
      return;
    }
    // “休息一下”只在一个地方有意义：聊天界面开着（大窗口，或桌面宠物的卡片）。
    // 它没有含义是“发一句话”，而是把聊天收起来、回到常驻形态：
    // 宠物模式贴到最近的侧边，灵动岛只收起聊天窗口。
    if (text == '休息一下' && (_expanded || _chat)) {
      unawaited(_restIntoShell());
      return;
    }
    unawaited(_send(text));
  }

  /// 收起聊天，回到常驻形态。
  /// 点叉关闭只是关卡片：宠物回到打开前的样子（原本吸附就还吸附，原本浮着就回浮着）。
  /// “休息一下”不同：不管之前什么状态，一律吸附到最近的侧边。
  /// 灵动岛只是收起聊天，位置不动。
  Future<void> _restIntoShell() async {
    if (_chat && !_expanded) {
      // “休息一下”不管之前什么状态，一律贴到最近的侧边。
      // 先收起再贴：收起时 foldChat 会把宠物放回原位，随后这一贴再把它拉到边上；
      // settlePet 同时清掉原位记录，所以后续不会再被拉回去。
      await _setChat(false);
      await _settlePet();
      return;
    }
    // 这里是“大窗口收起”。两个坑：
    // ① _setExpanded 首行是「状态一样就早退」，Dart 侧已经认为收起时它连
    //     setExpanded(false) 都不会发给原生，大窗口就留在屏幕上。收起是用户
    //     explicit 的要求，必须打到原生，所以这里强制下发。
    // ② 灵动岛的收起位置由原生 placeIsland 决定，不再额外贴边。
    await _setExpanded(false, forceNative: true);
    if (!mounted) return;
    if (_island) return;
    // 不管刚才 Dart 是不是已经以为收起了，都贴一次边：
    // 若原生之前残留着大窗口，贴边是唯一能把它拉回常驻形态的动作。
    await _settlePet();
  }

  /// 让原生层把宠物贴到最近的侧边，并把贴边方向同步给画笔。
  Future<void> _settlePet() async {
    try {
      final info = await _desktop.invokeMapMethod<String, dynamic>('settlePet');
      if (!mounted) return;
      setState(() => _dockSide = info?['side'] as String?);
    } on MissingPluginException {
      /* 本地预览没有原生层。 */
    } on PlatformException {
      /* 贴边失败就停在原位，不打断收起。 */
    }
  }

  void _openAbilityCenter({bool connection = false}) {
    ++_viewRevision;
    final fromSettings = _returnToAbility ? _abilityFromSettings : _settings;
    setState(() {
      _settings = false;
      _conversation ??= (reply: _reply, message: _lastMessage);
      _detailTitle = tr("能力中心");
      _abilityFromSettings = fromSettings;
      _returnToAbility = false;
      _taskView = false;
      _memoryView = false;
      _abilityView = true;
    });
  }

  void _openMemoryPage() {
    ++_viewRevision;
    setState(() {
      _settings = false;
      _conversation ??= (reply: _reply, message: _lastMessage);
      _detailTitle = tr("记忆");
      _taskView = false;
      _memoryView = true;
      _abilityView = false;
    });
  }

  /// Opens the read-only task list.
  ///
  /// Deliberately not routed through _send: nothing is sent, no turn starts, `busy` is untouched,
  /// and no cancel/abort/leaveDetail runs just to obtain data. The page is entered the same way as
  /// the other informational pages, so closing it restores the chat — draft included.
  Future<void> _openTaskPage() async {
    _viewRevision++;
    setState(() {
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
    setState(() {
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
      setState(() {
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
      setState(() {
        _taskLoading = false;
        _taskError = error is UnimplementedError
            ? tr("这条只读任务接口后端还没接通，所以现在看不到列表。")
            : tr("任务列表没取到，稍后再试。");
      });
    }
  }

  /// running / pending / everything else — the three groups the contract asks for. An unknown
  /// status lands in 其他 and is labelled with its raw value rather than being guessed.
  String _taskGroupOf(CompanionTask task) => switch (task.status) {
    'running' => 'running',
    'pending' || 'waiting_approval' || 'waiting_environment' => 'pending',
    _ => 'other',
  };

  /// 审批过了自动就作废了。卡片上仍写「等待授权」的话，用户会一直等一个不会到来的执行。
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

  /// 让用户改一条提醒的去向。
  ///
  /// 候选来自后端，只包含真能送达的目标（本机 + 已绑定会话）；
  /// 没绑定的渠道不列出来，避免选了才发现发不出去。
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

  Widget _taskCard(CompanionTask task) {
    final title = (task.title ?? task.text ?? '').trim();
    final meta = <String>[
      if (task.dueAt != null) tr("时间 {0}", [companionTimeLabel(task.dueAt!)]),
      if (task.repeatMinutes != null) tr("每 {0} 分钟", [task.repeatMinutes]),
      if (task.nextAttemptAt != null && task.nextAttemptAt != task.dueAt)
        tr("下次 {0}", [companionTimeLabel(task.nextAttemptAt!)]),
      // 跑过几次比“重试几次”有用：重复任务每趟会重置重试计数，天天失败也显成 0。
      if (task.runs != null && task.runs! > 1)
        tr("已运行 {0} 次", [task.runs])
      else if (task.attempts != null)
        tr("尝试 {0} 次", [task.attempts]),
      if (task.deliveryStatus != null)
        tr("投递 {0}", [
          switch (task.deliveryStatus) {
            'queued' => tr("已排队"),
            'received' => tr("已接收"),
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
          // 提醒可以改去别处。只对还在等执行的任务开放：已经发过的改也没意义。
          if (task.kind == 'reminder' && task.status == 'pending')
            TextButton(
              onPressed: () => unawaited(_changeTaskChannel(task)),
              child: Text(tr("改提醒渠道")),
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

  /// 列表顶部那一行：更早的内容还在后端，点一下再取一窗。
  ///
  /// 不自动随滚动加载：长会话往上翻时反复补页不好控制，而且这块没有能盯住的大窗测试。
  /// 点一下是明确的动作，取多少、何时取都看得见。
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
              onPressed: () => setState(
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

  PupuSymbol _actionSymbol(String text) => switch (text) {
    '查看记忆' => PupuSymbol.memory,
    '授权文件夹' || '取消文件授权' => PupuSymbol.folder,
    '查看任务' => PupuSymbol.clock,
    '设置模型' => PupuSymbol.settings,
    '我的能力' || '你的能力' => PupuSymbol.grid,
    '休息一下' => PupuSymbol.moon,
    '计划' => PupuSymbol.list,
    '三思' => PupuSymbol.spark,
    _ => PupuSymbol.spark,
  };

  /// 一条排队消息：序号、正文、改、删。
  ///
  /// 正文只占一行并省略，因为它随时可能会被发出去，不需要在这里全文阅读；
  /// 要细看就点开编辑，那样它回到输入框里，是完整可改的。
  /// 把排队里的这条直接塞进正在跑的那一轮。
  ///
  /// 模式插不进去：计划/三思改的是整轮的轮数和工具表，轮已经开始就改不了，
  /// 硬插只能把标记默默丢掉。带文件的消息同理——引导只送图片，文件会丢。
  /// 这两种情况按钮直接禁用，不让人点了才发现。
  Future<void> _steerQueued(_QueuedMessage item) async {
    final run = _run;
    if (item.plan ||
        item.think ||
        item.attachments.any((draft) => !draft.mime.startsWith('image/'))) {
      return;
    }
    if (run == null || run.sessionId == null || !_canSteer) {
      // 这一轮刚好结束了：留在队列里，下一轮开始时照样发得出去。
      return;
    }
    final result = await _harness.steer(
      guidanceId: 'g${DateTime.now().microsecondsSinceEpoch}',
      text: item.text,
      sessionId: run.sessionId!,
      targetRunId: run.requestId,
      runEpoch: run.epoch,
      attachments: item.attachments,
    );
    if (!mounted) return;
    if (!result.accepted) {
      setState(() {
        _steerRefusal = result.reason;
        _steerRefusalFromQueue = true;
      });
      return;
    }
    setState(() {
      _steerRefusal = null;
      _steerRefusalFromQueue = false;
      _queued.remove(item);
    });
  }

  Widget _queueRow(_QueuedMessage item, {required int index}) => Row(
    children: [
      Text(
        '${index + 1}',
        style: TextStyle(
          fontSize: 11,
          color: PupuColors.of(context).muted,
          fontFeatures: [FontFeature.tabularFigures()],
        ),
      ),
      const SizedBox(width: 8),
      if (item.plan || item.think) ...[
        Text(
          '#${tr(item.plan ? '计划' : '三思')}',
          style: PupuType.caption(context)
              .copyWith(color: PupuColors.of(context).secondary),
        ),
        const SizedBox(width: 6),
      ],
      Expanded(
        child: Text(
          _displayText(item.text),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontSize: 12, color: PupuColors.of(context).text),
        ),
      ),
      IconButton(
        tooltip: item.plan || item.think
            ? tr("挂着模式的消息只能整轮发")
            : item.attachments.any((draft) => !draft.mime.startsWith('image/'))
            ? tr("带文件的消息只能排队发")
            : tr("改成引导"),
        visualDensity: VisualDensity.compact,
        icon: const PupuIcon(PupuSymbol.insert, size: 15),
        onPressed:
            item.plan ||
                item.think ||
                item.attachments.any(
                  (draft) => !draft.mime.startsWith('image/'),
                )
            ? null
            : () => _steerQueued(item),
      ),
      IconButton(
        tooltip: tr("改这条"),
        visualDensity: VisualDensity.compact,
        icon: const PupuIcon(PupuSymbol.compose, size: 15),
        onPressed: () => _editQueued(item),
      ),
      IconButton(
        tooltip: tr("删掉这条"),
        visualDensity: VisualDensity.compact,
        icon: const PupuIcon(PupuSymbol.close, size: 15),
        onPressed: () => _removeQueued(item),
      ),
    ],
  );

  Widget _chatCard() => Align(
    alignment: Alignment.topCenter,
    child: Container(
      constraints: _expanded ? const BoxConstraints(maxWidth: 880) : null,
      decoration: BoxDecoration(
        color: _expanded
            ? PupuColors.of(context).surface
            : PupuColors.of(context).canvas,
        borderRadius: BorderRadius.circular(_expanded ? 0 : 22),
        border: _expanded
            ? null
            : Border.all(color: PupuColors.of(context).border),
        boxShadow: _expanded
            ? null
            : [
                BoxShadow(
                  // 深色下不能用黑色阴影——黑底加黑阴影等于没阴影，改用稍亮的光。
                  color: PupuColors.of(context).hover,
                  blurRadius: 24,
                  offset: Offset(0, 8),
                ),
              ],
      ),
      padding: _expanded
          ? EdgeInsets.fromLTRB(
              MediaQuery.sizeOf(context).width < 900 ? 22 : 44,
              14,
              MediaQuery.sizeOf(context).width < 900 ? 22 : 44,
              // 底部这条留白本来由窗口最下面那行字撑着；那行没了，得自己补上，
              // 否则输入框会直接抵到窗口边缘。
              22,
            )
          : const EdgeInsets.fromLTRB(16, 10, 16, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (!_expanded)
            Row(
              children: [
                Text(
                  'pupu',
                  style: PupuType.label(context).copyWith(
                    color: PupuColors.of(context).secondary,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    _notice == null
                      ? ((_detailTitle == null ? null : tr(_detailTitle!)) ??
                            (_previewSession != null
                                ? tr("浏览中 · 任务继续运行")
                                : _viewingTask
                                // The turn keeps running while the card shows a task record, so
                                // say so: without this the switch looked like an interruption
                                // even though nothing was cancelled.
                                ? (_busy || _harness.backgroundBusy
                                      ? tr("任务记录 · 仍在进行")
                                      : tr("任务记录"))
                                : _headerLabel))
                      : (_notice!.kind == 'reminder' ? tr("到点提醒") : tr("任务结果")),
                    style: PupuType.caption(context),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.end,
                  ),
                ),
                IconButton(
                  tooltip: tr("设置"),
                  onPressed: _openSettings,
                  icon: const PupuIcon(PupuSymbol.settings, size: 17),
                  visualDensity: VisualDensity.compact,
                ),
                IconButton(
                  tooltip: tr("展开窗口"),
                  onPressed: () => _setExpanded(!_expanded),
                  icon: const PupuIcon(PupuSymbol.expand, size: 17),
                  visualDensity: VisualDensity.compact,
                ),
                IconButton(
                  tooltip: _settings || _notice != null || _conversation != null
                      ? tr("返回聊天")
                      : tr("收起"),
                  onPressed: _closeOrReturn,
                  icon: PupuIcon(
                    // One × for every page that closes back to the chat. The task list used to
                    // draw an arrow here, which read as a different kind of action.
                    PupuSymbol.close,
                    size: 18,
                  ),
                  visualDensity: VisualDensity.compact,
                ),
              ],
            ),
          SizedBox(height: _expanded ? 12 : 8),
          Expanded(child: _messageBody()),
          if (!_settings && !_taskView && !_memoryView && !_abilityView)
            ScrollConfiguration(
              behavior: ScrollConfiguration.of(context).copyWith(
                dragDevices: {
                  PointerDeviceKind.touch,
                  PointerDeviceKind.mouse,
                  PointerDeviceKind.trackpad,
                  PointerDeviceKind.stylus,
                },
              ),
              child: SingleChildScrollView(
                key: const ValueKey('quick-actions'),
                scrollDirection: Axis.horizontal,
                child: Row(
                  children:
                      (_notice == null
                              ? _harness.suggestions
                                    .where(
                                      (text) =>
                                          _harness.sensitiveInput ||
                                          _detailTitle == '连接大脑' ||
                                          ![
                                            '设置模型',
                                            '授权文件夹',
                                            '取消文件授权',
                                          ].contains(text),
                                    )
                                    .toList()
                              : ['知道了'])
                          .map(
                            (text) => Padding(
                              padding: const EdgeInsets.only(right: 6),
                              child: PupuQuickAction(
                                label: tr(text),
                                icon: PupuIcon(_actionSymbol(text), size: 14),
                                onPressed: _notice != null
                                    // 关掉一条通知只是收起界面，不动正在跑的任何事。
                                    // 之前它被 `_working` 一并禁掉，于是任务跑到一半时
                                    // 弹出提醒，用户只能找右上角那个 ×——两个按钮做同一件事，
                                    // 却只有一个能用，这是没道理的。
                                    ? _dismissNotice
                                    : (_working &&
                                              text != '我的能力' &&
                                              text != '计划' &&
                                              text != '三思'
                                          ? null
                                          : () => _activateChip(text)),
                              ),
                            ),
                          )
                          .toList(),
                ),
              ),
            ),
          if (!_settings && !_taskView && !_memoryView && !_abilityView)
            const SizedBox(height: 10),
          if (!_settings &&
              !_taskView &&
              !_memoryView &&
              !_abilityView &&
              _quotes.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (var i = 0; i < _quotes.length; i++)
                    _removableChip(
                      tr("引用：{0}", [_singleLine(_quotes[i].text, 42)]),
                      () => setState(() => _quotes.removeAt(i)),
                    ),
                ],
              ),
            ),
          // 排队中的消息在附件上方，和附件一样属于“还没发出去”的东西。
          // 只展开前几条：排到很多条的时候，把它们全铺在这里会把输入框挤走。
          if (!_settings &&
              !_taskView &&
              !_memoryView &&
              !_abilityView &&
              _queued.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (
                    var i = 0;
                    i < _queued.length && i < _visibleQueued;
                    i += 1
                  )
                    _queueRow(_queued[i], index: i),
                  if (_queued.length > _visibleQueued)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(
                        style: TextButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                          foregroundColor: PupuColors.of(context).secondary,
                        ),
                        onPressed: _openQueueSheet,
                        child: Text(
                          tr("还有 {0} 条排队中的消息", [
                            _queued.length - _visibleQueued,
                          ]),
                          style: const TextStyle(fontSize: 11),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          // Staged attachments sit just above the composer so they are visible while typing.
          // Each chip shows its own real state and can be removed individually; a chip that is
          // already being sent cannot be removed, and removal never touches the session.
          if (!_settings &&
              !_taskView &&
              !_memoryView &&
              !_abilityView &&
              _pendingAttachments.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final draft in _pendingAttachments)
                    _removableChip(
                      draft.isFailed
                          ? '${draft.name}：${draft.reason ?? tr('发送失败')}'
                          : draft.status == 'sending'
                          ? tr("{0}（发送中）", [draft.name])
                          : draft.name,
                      draft.status == 'sending'
                          ? null
                          : () => setState(
                              () => _pendingAttachments.remove(draft),
                            ),
                      failed: draft.isFailed,
                    ),
                ],
              ),
            ),
          if (!_settings && !_taskView && !_memoryView && !_abilityView)
            PupuInputSurface(
              enabled:
                  _previewSession == null && !_viewingTask && !_historyLoading,
              radius: 18,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: Row(
                  children: [
                    // Attachment entry sits with the composer controls. Choosing happens through
                    // the native panel, and whatever it returns becomes a visible chip at once,
                    // so nothing is sent without the user seeing it first. Disabled while
                    // browsing history or a task record, unlike the text field's own guard.
                    IconButton(
                      tooltip: tr("添加图片或文件"),
                      visualDensity: VisualDensity.compact,
                      icon: const PupuIcon(PupuSymbol.attachment, size: 18),
                      onPressed:
                          _viewingTask || _previewSession != null || _settings
                          ? null
                          : () async {
                              final picked = await _harness.chooseAttachments();
                              if (!mounted || picked.isEmpty) return;
                              setState(
                                () => _pendingAttachments.addAll(picked),
                              );
                            },
                    ),
                    if (_planMode && _previewSession == null && !_settings)
                      _modeToken(
                        context,
                        label: '计划',
                        cancelHint: tr('取消计划'),
                        onCancel: () => setState(() => _planMode = false),
                      ),
                    if (_tripleThink && _previewSession == null && !_settings)
                      _modeToken(
                        context,
                        label: '三思',
                        cancelHint: tr('取消三思'),
                        onCancel: () => setState(() => _tripleThink = false),
                      ),
                    Expanded(
                      child: TextField(
                        enabled:
                            !_viewingTask &&
                            !_historyLoading &&
                            _previewSession == null,
                        controller: _previewSession == null
                            ? _input
                            : _previewInput,
                        focusNode: _inputFocus,
                        onTap: _focusInput,
                        autofocus: false,
                        minLines: 1,
                        maxLines: _harness.sensitiveInput ? 1 : 4,
                        keyboardType: _harness.sensitiveInput
                            ? TextInputType.text
                            : TextInputType.multiline,
                        textInputAction: TextInputAction.send,
                        onEditingComplete: () {},
                        maxLength: 4096,
                        obscureText: _harness.sensitiveInput,
                        autocorrect: !_harness.sensitiveInput,
                        enableSuggestions: !_harness.sensitiveInput,
                        style: PupuType.chat(context),
                        decoration: InputDecoration(
                          hintText: _previewSession != null
                              // Say the turn is still running, not just that this view is temporary:
                              // the user reported the switch as looking like an interruption, and this
                              // is the line they actually see while a task record is open.
                              ? ((_busy || _harness.backgroundBusy)
                                    ? tr("正在浏览；任务仍在进行，完成后可在此继续对话")
                                    : tr("正在浏览；任务完成后可在此继续对话"))
                              : _viewingTask
                              ? tr("这是任务记录，请从左侧选择对话")
                              : _harness.sensitiveInput
                              ? tr("在这里安全粘贴密钥…")
                              : _voiceListening
                              ? tr("正在听…松开或点麦克风结束")
                              : _busy || _harness.backgroundBusy
                              ? (_steerRefusal != null
                                    ? (_steerRefusalFromQueue
                                          ? tr("引导没成功（{0}），这条还在排队", [
                                              _steerRefusal,
                                            ])
                                          : tr("引导被拒绝（{0}）：文字保留在输入框", [
                                              _steerRefusal,
                                            ]))
                                    : _guidance.isNotEmpty
                                    ? tr("已引导 {0} 条，等待采纳", [_guidance.length])
                                    : _canSteer
                                    ? (_queued.isEmpty
                                          ? tr("我还在忙：回车排队，⌘回车当场引导")
                                          : tr("已排队 {0} 条，⌘回车可当场引导", [
                                              _queued.length,
                                            ]))
                                    : (_queued.isEmpty
                                          ? tr("我还在忙，回车可以把消息排队")
                                          : tr("已排队 {0} 条，回车继续排", [
                                              _queued.length,
                                            ])))
                              : _collaborationBusy
                              ? tr("正在处理 Codex 的协作消息…")
                              : _guidance.isNotEmpty
                              ? tr("已引导 {0} 条，等待采纳", [_guidance.length])
                              : tr("跟 pupu 说句话…"),
                          hintStyle: TextStyle(
                            fontSize: 13,
                            color: PupuColors.of(context).muted,
                          ),
                          contentPadding: EdgeInsets.symmetric(
                            vertical: _expanded ? 16 : 12,
                          ),
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          filled: false,
                          counterText: '',
                        ),
                        onChanged: (_) {
                          // Any real edit ends history browsing without clearing the text.
                          if (!_applyingHistory) _historyIndex = -1;
                          if (_voiceSession != null) unawaited(_cancelVoice());
                        },
                        onSubmitted: (_) => _send(),
                      ),
                    ),
                    IconButton(
                      tooltip: _voiceListening ? tr("结束语音输入") : tr("语音输入"),
                      onPressed: _voiceListening ? _endVoice : _startVoice,
                      icon: PupuIcon(
                        _voiceListening ? PupuSymbol.stop : PupuSymbol.mic,
                        size: 17,
                        color: _voiceListening
                            ? PupuColors.of(context).accent
                            : null,
                      ),
                      visualDensity: VisualDensity.compact,
                    ),
                    IconButton(
                      tooltip: _busy || _harness.backgroundBusy
                          ? tr("停止")
                          : tr("发送"),
                      onPressed: _busy || _harness.backgroundBusy
                          ? _stopTurn
                          : () => _send(),
                      icon: PupuIcon(
                        _busy || _harness.backgroundBusy
                            ? PupuSymbol.stop
                            : PupuSymbol.send,
                        size: 18,
                        color: PupuColors.of(context).onAccent,
                      ),
                      style: IconButton.styleFrom(
                        backgroundColor: PupuColors.of(context).text,
                        shape: const CircleBorder(),
                        minimumSize: const Size(32, 32),
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    ),
  );
}

class _DesktopClipper extends CustomClipper<Rect> {
  const _DesktopClipper(this.desktop);
  final Rect? desktop;
  @override
  Rect getClip(Size size) =>
      desktop?.intersect(Offset.zero & size) ?? Offset.zero & size;
  @override
  bool shouldReclip(covariant _DesktopClipper oldClipper) =>
      desktop != oldClipper.desktop;
}

/// Hover-only affordance for one message in the large window: a secondary copy icon
/// plus the recorded send time, pinned to the bottom-left of that message. Nothing is
/// drawn at rest, so the layout never shifts and the message itself never turns grey.
/// The stamp under a message: the clock alone for today, 「昨天」 for yesterday, then the date.
///
/// Day counting goes through UTC date numbers because local midnights are not 24 hours apart
/// across a daylight-saving change: on a spring-forward day they are 23 hours apart and
/// `difference().inDays` truncates that to 0, which would label yesterday as today. Public and
/// injectable so that case can be tested with a fixed clock instead of waiting for March.
String companionTimeLabel(DateTime at, {DateTime? now}) {
  String two(int value) => value < 10 ? '0$value' : '$value';
  final local = at.toLocal();
  final clock = '${two(local.hour)}:${two(local.minute)}';
  final current = (now ?? DateTime.now()).toLocal();
  final days = DateTime.utc(
    current.year,
    current.month,
    current.day,
  ).difference(DateTime.utc(local.year, local.month, local.day)).inDays;
  if (days == 0) return clock;
  if (days == 1) return tr("昨天 {0}", [clock]);
  return '${local.month}/${local.day} $clock';
}

class _MessageMeta extends StatefulWidget {
  const _MessageMeta({
    required this.message,
    required this.child,
    this.rightAligned = false,
  });
  final CompanionMessage message;
  final Widget child;
  final bool rightAligned;
  @override
  State<_MessageMeta> createState() => _MessageMetaState();
}

class _MessageMetaState extends State<_MessageMeta> {
  bool _hover = false;
  bool _copied = false;

  Timer? _reset;

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.message.text));
    if (!mounted) return;
    setState(() => _copied = true);
    // A cancellable timer, not a bare Future.delayed: the confirmation mark must not
    // outlive this widget (or the test tree) when the row scrolls away or is rebuilt.
    _reset?.cancel();
    _reset = Timer(const Duration(milliseconds: 1200), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  void dispose() {
    _reset?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final at = widget.message.at;
    final time = at == null ? '' : companionTimeLabel(at);
    final muted = PupuColors.of(context).muted;
    return MouseRegion(
      onEnter: (_) {
        if (!_hover) setState(() => _hover = true);
      },
      onExit: (_) {
        if (_hover) setState(() => _hover = false);
      },
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: widget.rightAligned
            ? CrossAxisAlignment.end
            : CrossAxisAlignment.start,
        children: [
          widget.child,
          // A fixed-height slot reserved by every message. Hovering only switches the
          // opacity of the affordance, so the item never changes height and the
          // neighbouring messages never shift. Hidden content is not hit-testable and
          // is excluded from semantics, so it can never eat a selection or a click.
          SizedBox(
            height: 20,
            child: ExcludeSemantics(
              excluding: !_hover,
              child: IgnorePointer(
                ignoring: !_hover,
                child: AnimatedOpacity(
                  duration: MediaQuery.disableAnimationsOf(context)
                      ? Duration.zero
                      : const Duration(milliseconds: 120),
                  opacity: _hover ? 1 : 0,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Semantics(
                        button: true,
                        label: tr("复制这条消息"),
                        child: MouseRegion(
                          cursor: SystemMouseCursors.click,
                          child: GestureDetector(
                            onTap: _copy,
                            behavior: HitTestBehavior.opaque,
                            child: Padding(
                              padding: const EdgeInsets.all(2),
                              child: PupuIcon(
                                _copied ? PupuSymbol.check : PupuSymbol.copy,
                                size: 13,
                                color: muted,
                              ),
                            ),
                          ),
                        ),
                      ),
                      if (time.isNotEmpty) ...[
                        const SizedBox(width: 6),
                        Text(
                          time,
                          style: PupuType.caption(context),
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
    );
  }
}

/// A staged quote. Identity matters: the same text quoted again later is a
/// different quote, so an older ACK can never consume it.
class _Quote {
  _Quote(this.text);

  final String text;
  final int id = ++_nextQuoteId;

  static int _nextQuoteId = 0;
}

/// A message waiting for the running turn to finish.
///
/// 文本和身份分开：编辑只换文本、保留 id，所以一条排队项在改错字之后还是同一条，
/// 删除时也不会连坐掉后面那句同样的话。
class _QueuedMessage {
  _QueuedMessage(
    this.text, {
    this.attachments = const [],
    this.plan = false,
    this.think = false,
  });

  String text;

  /// 排队时挂着的模式。
  ///
  /// 模式是这句话的属性，不是输入框的属性：排到它才发，那时候输入框早换了内容。
  /// 读当时的状态就等于没挂——用户点了三思，排进去却悄悄变成了普通一句。
  final bool plan;
  final bool think;

  /// 排队时输入框里的附件。
  ///
  /// 以前排队只带走文字，输入框一清空，附件就跟着消失了：用户明明贴了图，
  /// 消息也排上了，图却从来没发出去。附件必须跟着这条消息一起排队、一起发。
  final List<CompanionAttachmentDraft> attachments;

  final int id = ++_nextQueuedId;

  static int _nextQueuedId = 0;
}

/// 攒还没交给界面的流式片段。
///
/// 模型吐 token 的速度远高于屏幕刷新：一段回复里每秒能来上百个，而屏幕一秒只画
/// 得到几十帧。每个 token 都 setState 一次，多出来的重建根本没机会显示，只是把
/// 整页反复重搭。攒到下一帧一次交出去，文字一个不少，重建次数只跟帧率走。
class _PartialBuffer {
  final _text = StringBuffer();

  void write(String delta) => _text.write(delta);

  /// 取走已经攒下的内容，并把缓冲清空。
  String take() {
    if (_text.isEmpty) return '';
    final text = _text.toString();
    _text.clear();
    return text;
  }
}

/// 点开顶部那行摘要看到的完整清单。只读：右边的勾是模型自己打的。
class _PlanDialog extends StatelessWidget {
  const _PlanDialog({required this.plan});

  final CompanionPlan plan;

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    return AlertDialog(
      backgroundColor: colors.panel,
      title: Text(tr("任务清单"), style: PupuType.section(context)),
      content: SizedBox(
        width: 420,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 420),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final step in plan.steps)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        SizedBox(
                          width: 20,
                          child: Text(
                            step.done
                                ? '✓'
                                : step.blocked
                                ? '!'
                                : step.running
                                ? '›'
                                : '·',
                            style: PupuType.label(context).copyWith(
                              color: step.blocked
                                  ? colors.error
                                  : step.done
                                  ? colors.muted
                                  : colors.text,
                            ),
                          ),
                        ),
                        Expanded(
                          child: Text(
                            step.step,
                            style: step.blocked
                                ? PupuType.body(context).copyWith(color: colors.error)
                                : step.done
                                ? PupuType.hint(context).copyWith(
                                    decoration: TextDecoration.lineThrough,
                                  )
                                : PupuType.body(context),
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(tr("关闭")),
        ),
      ],
    );
  }
}
