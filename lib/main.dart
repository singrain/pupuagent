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
import 'agent/desktop_host.dart';
import 'widgets/windows_chat.dart';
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
import 'widgets/live_panel.dart';
import 'widgets/live_pill.dart';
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
  /// Appearance: system / light / dark.
  ///
  /// Here, not in settings: themeMode is a MaterialApp parameter; settings grab
  /// this setter via PupuThemeScope.
  ThemeMode _themeMode = ThemeMode.system;

  /// Language preference: `system`, or a specific language.
  ///
  /// The preference (maybe system), not the resolved language — mixing them makes
  /// follow-system indistinguishable from a real choice.
  String _localePreference = 'system';

  void _applyThemeMode(ThemeMode mode) {
    if (mode == _themeMode) return;
    setState(() => _themeMode = mode);
  }

  /// Switch language at the root, so MaterialApp locale and tr() change together.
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
    // User's choice; unreadable falls back to system.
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
      child: DesktopHost.current.nativeDesktop
          ? CompanionDesktop(harness: widget.harness)
          : WindowsChat(harness: widget.harness),
    ),
  );
}

/// Pass the current appearance and its setter down — its own InheritedWidget, since
///
/// a rebuild would touch the whole tree.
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

  /// Current language preference (maybe `system`); changing it must happen at the root.
  /// MaterialApp locale lives there; a child setState cannot reach it.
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

  /// Next message runs plan mode: true while the #plan chip is attached, cleared on send.
  bool _planMode = false;

  /// Next message runs triple-think (three real passes). Mutually exclusive with [_planMode].
  bool _tripleThink = false;

  /// Current triple-think round: round and seconds only, no draft text.
  CompanionThinkRound? _think;
  DateTime? _thinkStartedAt;
  Timer? _thinkTicker;

  /// Dock badge: unread count from the backend.
  int _unreadCount = 0;

  /// System notifications for unread; off in settings means quiet.
  bool _notificationsEnabled = true;

  /// Sessions already notified.
  ///
  /// Distinguishes new arrivals from old unread; otherwise every refresh would
  /// re-notify.
  Set<String> _notifiedSessions = {};
  bool _expanded = false;
  String _displayMode = 'desktop';

  /// Mirrors the native setting. Default is on, matching the bundle: the app is a normal app until
  /// the user turns the Dock icon off.
  bool _dockIcon = true;

  /// What the top-left X does: '' unset / 'collapse' collapse / 'close' dock only;
  /// asked once, then stored natively.
  String _closeAction = '';
  bool _closeAsking = false;

  /// Channel bindings; null = not loaded yet, shown as not connected rather than assumed.
  Map<String, dynamic>? _channelStatus;
  /// Whether remote access is on; the sidebar summary needs it without opening
  /// settings.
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

  // Live mode (real-time desktop assistant). State mirrors backend live events.
  bool _liveActive = false;
  String _livePhase = 'listening';
  String _liveTask = '';
  String _liveSay = '';
  String _liveAction = '';
  String _liveNotice = '';
  bool _liveListening = false;
  bool _liveMicOn = false;
  bool _liveScreenOn = false;
  bool _liveControlOn = false;
  String _liveSayStreamId = '';
  bool _liveBargeInPending = false;
  bool _liveNative = false;
  bool _liveNativeUserOpen = false;
  Map<String, dynamic>? _liveRealtime;
  String _liveSpeechLang = 'auto'; // auto | zh | en
  String _livePartialText = '';
  int _livePartialSentAt = 0;
  Map<String, dynamic>? _liveConfirm;
  final List<LiveLine> _liveLines = [];
  int? _voiceSession;
  String _voicePrefix = '';
  String _voiceSuffix = '';
  bool _historyLoading = false;
  int _historyRevision = 0;
  // One window of history: whole sessions mean serialising 78MB across the process
  // boundary; older pages fetched on demand.
  static const _historyWindow = 300;
  // Total messages in the session (excluding earlier pages) for the load-earlier button.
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
  // Spaces: local H5 mini-apps listed in the sidebar; pages load in the space view.
  List<CompanionSpace> _spaces = [];
  bool _spacesLoading = false;
  // Both groups collapse; default false until the user toggles.
  bool _sessionsCollapsed = false;
  bool _spacesCollapsed = false;
  // Open space; when set the main area shows the space view.
  /// Open space tab as an id, not an object.
  ///
  /// An object would leave a stale copy after rename or removal: store the id and look
  /// it up in [_spaces] every time.
  final List<String> _spaceTabs = [];
  int _spaceTabIndex = -1;

  /// The space for the current tab, looked up fresh.
  ///
  /// -1 = viewing chat with the space tab hidden (back to chat), not closed.
  CompanionSpace? get _activeSpace {
    if (_spaceTabIndex < 0 || _spaceTabIndex >= _spaceTabs.length) return null;
    final id = _spaceTabs[_spaceTabIndex];
    return _spaces.where((item) => item.id == id).firstOrNull;
  }
  // Messages from space pages arrive via window.webkit.messageHandlers.pupu;
  // handle by kind whitelist.
  final _spaceEvents = MethodChannel('pupu/space-events');
  // Sidebar search: titles filtered locally at once, bodies scanned by the backend
  // (may return partial).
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

  /// Recently deleted sessions: an in-flight refresh can bring the row back; keep a
  /// note and apply it.
  final Set<String> _deletedSessions = {};

  /// Per-row leave delay: a shared Timer let a later row cancel an earlier one, leaving
  ///
  /// its icon lit. Each row now owns its own.
  final Map<String, Timer> _hoverReset = {};
  final TextEditingController _renameController = TextEditingController();
  // Manual double-click detection. A GestureDetector(onDoubleTap) would make every
  // single tap wait for the double-tap timeout, which delays ordinary row selection.
  ({DateTime at, String id})? _lastRowTap;
  /// Double-click rename for space rows, manual detection like sessions (onDoubleTap
  /// delays single clicks).
  ({DateTime at, String id})? _lastSpaceTap;
  String? _renamingSpace;
  final TextEditingController _spaceRenameController = TextEditingController();
  List<CompanionMessage> _thread = [];
  final _threadScroll = ScrollController();
  final _compactScroll = ScrollController();
  bool _openingChat = false;
  bool _busy = false;

  /// Is the window active — decides whether to notify.
  bool _appActive = true;
  /// Current turn's plan; keeps the last snapshot after the turn.
  CompanionPlan? _plan;

  /// Running helpers, one label each; empty = none.
  ///
  /// Like the triple-think line: the user must see work happening.
  List<String> _helperTasks = const [];

  /// Poll did sessions change every few seconds: no push channel, so finished work
  /// would otherwise wait for the next message.
  Timer? _idleWatch;

  /// Last seen revision; unchanged means no reload.
  String? _seenRevision;
  String? _pendingDream;

  /// Turn start time for the elapsed indicator; the widget can't track it (a rebuild
  /// resets it).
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

  /// Streamed pieces not yet handed to the UI.
  ///
  /// Batch streamed tokens per frame: a setState per token rebuilt the whole page for
  /// nothing visible.
  final _pendingPartial = _PartialBuffer();

  /// Model reasoning, separate from the answer.
  final _pendingReasoning = _PartialBuffer();
  String _reasoningText = '';
  bool _reasoningOpen = false;
  /// The settings switch; off by default.
  bool _showReasoning = false;
  bool _partialFlushScheduled = false;
  final _turnMessages = <String>[];
  // Messages typed while a turn is running. They are sent in order once the current
  // turn finishes instead of being dropped on the floor.
  /// Messages queued for after this turn — not in the stream until sent.
  ///
  /// Each has an id for edit/delete.
  final _queued = <_QueuedMessage>[];

  /// Max queued rows above the composer; more collapses into one entry.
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
  // Attachments already sent but possibly rejected: keep the file to restore on refusal.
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

  /// Whether a refusal came from a queued row or the composer — the text returns to different places.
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

  /// Chosen options per card id, for card display only.
  ///
  /// The real choice is sent as a user message and stored.
  final Map<String?, String> _choicesMade = {};

  /// The Tasks page. It is not a conversation: no message is sent and no turn is started, so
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
  /// Queue cap and drop count live in NoticeQueue, a separate class so the rules can be
  /// tested.
  Timer? _moodTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _harness = widget.harness ?? PiHarness();
    // Bubbles don't know the harness: hand over image fetching at startup.
    CompanionImageLoader.register(
      (sessionId, messageId, index) =>
          _harness.messageImage(sessionId, messageId, index: index),
    );
    _reply = _harness.initialReply;
    // Light poll every 3s for the revision; not while busy.
    _idleWatch = Timer.periodic(
      const Duration(seconds: 3),
      (_) => unawaited(_watchForExternalWords()),
    );
    _harness.onReasoning = (delta) {
      if (!mounted || !_busy || !_showReasoning) return;
      _pendingReasoning.write(delta);
      // Batch to the next frame like the body: reasoning tokens are denser.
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
        // The answer started: stop reasoning and collapse it.
        if (_reasoningOpen) setState(() => _reasoningOpen = false);
        // Final round streaming: round status ends, the answer begins.
        if (_think != null) {
          _thinkTicker?.cancel();
          setState(() => _think = null);
        }
        // Decide whether to follow *before* the new text grows the extent,
        // otherwise a reader who scrolled up looks like they are at the bottom.
        final followThread =
            _threadScroll.hasClients && _threadScroll.offset < 80;
        final followCompact = _nearCompactBottom();
        // Batch per frame: a setState per token rebuilt everything and made typing
        // laggy.
        _pendingPartial.write(delta);
        if (!_partialFlushScheduled) {
          _partialFlushScheduled = true;
          // One microtask coalesces the batch into a single rebuild.
          //
          // No 16ms timer: it delays text by a frame and makes scroll, selection and
          // tests race; a microtask is enough.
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
        // Empty means this piece cleaned to nothing: only used to wipe dirty streamed
        // text, never added as a reply.
        if (text.trim().isEmpty) {
          _partial = '';
          _pendingPartial.take();
          return;
        }
        // A react turn: this text is the emoji, already attached — don't draw a bubble
        // (the mini window reads _turnMessages too).
        final echo = isReactionEcho(_thread, text);
        if (!echo) _turnMessages.add(text);
        _partial = '';
        _reasoningText = '';
        _reasoningOpen = false;
        // This piece landed in text; clear the leftover buffer before the next.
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
    // Plan pushed live; history remains authoritative after switching or restart.
    _harness.onPlan = (plan) {
      if (!mounted) return;
      // Don't let an old event steal a session already locked by history.
      final current = _plan;
      if (current != null && current.sessionId != null && current.sessionId != _activeSessionId) {
        return;
      }
      setState(() => _plan = CompanionPlan(_activeSessionId, plan.steps));
    };
    // Helpers dispatched / returned; empty list means all back.
    _harness.onHelper = (tasks) {
      if (!mounted) return;
      setState(() => _helperTasks = tasks);
    };
    _harness.onRemoteRead = (id) {
      if (!mounted) return;
      _notifiedSessions.remove(id);
      if (_pendingDream == id) setState(() => _pendingDream = null);
    };
    // A channel chat was created in the background: refresh the sidebar list only.
    _harness.onChannelStatus = () => unawaited(_loadChannels());
    _harness.onChannelSessions = () {
      if (!mounted) return;
      if (!_historyLoading) unawaited(_loadHistory(loadMessages: false));
      // A new channel conversation: recount rather than incrementing.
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
      // Rounds only, no draft text; the timer measures this round, restarted each round.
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
          // put not-confirmed-delivered on screen before the reply had even started. It stays a neutral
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
    _harness.onLive = _onLiveEvent;
    // The compact card can run for hours without ever opening the expanded window, so
    // the session identity is resolved at startup rather than on expand.
    unawaited(_ensureActiveSession());
    _harness.onNotice = (notice) {
      if (!mounted) return;
      // Duplicates are blocked by the queue; dropping oldest and counting happen there too.
      if (!_notices.add(notice)) return;
      setState(() {});
      if (notice.completed) _completed();
      // Background finishes or items needing review: recount unread.
      unawaited(_refreshUnread());
      // A scheduled task may have refreshed a space's files; re-read the list so
      // its update dot appears without waiting for the user's next turn.
      unawaited(_loadSpaces());
      // The outcome was written into its conversation as a real message; show it now
      // when that conversation is already on screen.
      if (notice.sessionId == _selectedSession && !_working) {
        unawaited(_loadHistory(allowActivate: false));
      }
      unawaited(_revealNotice());
    };
    // The backend may deliver on launch: decide whether to expand after the display mode restores.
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
    // The sidebar summary lists connected channels: fetch at startup.
    unawaited(_loadChannels());
    // Collapse state and space list fetched at startup.
    unawaited(_loadSidebarSections());
    unawaited(_loadSpaces());
    // Load UI preferences at startup: the reasoning switch must apply from the first turn.
    unawaited(_loadUiPrefs());
    _spaceEvents.setMethodCallHandler(_onSpaceMessage);
    unawaited(_refreshUnread());
    _clock = AnimationController(vsync: this, duration: const Duration(days: 1))
      ..repeat();
    _desktop.setMethodCallHandler((call) async {
      if (call.method == 'closeRequested') {
        // First X: ask here which action.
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
        // Window focused: the open session is seen, recount total (other sessions
        // unaffected).
        unawaited(_markCurrentSeen());
      }
      if (call.method == 'notificationClicked') {
        // Clicking a notification opens that session.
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
      if (call.method == 'liveSpeechEvent') {
        _handleLiveSpeech(Map<String, dynamic>.from(call.arguments as Map));
      }
      if (call.method == 'liveHudAction') {
        final args = Map<String, dynamic>.from(call.arguments as Map);
        final action = args['action'] as String? ?? '';
        if (action == 'interrupt') unawaited(_liveInterrupt());
        if (action == 'stop') unawaited(_stopLive());
        if (action == 'send') {
          unawaited(_sendLive(args['text'] as String? ?? ''));
        }
        if (action == 'confirm') {
          unawaited(_confirmLive(args['approved'] == true));
        }
        if (action == 'language') unawaited(_cycleLiveSpeechLang());
        if (action == 'capability') {
          unawaited(_setLiveCapability(
            args['capability'] as String? ?? '',
            args['enabled'] == true,
          ));
        }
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
      /* Widget preview: expanded by default. */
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
      /* Widget preview: state lives in this run only. */
    } catch (_) {
      // A failed save doesn't block the collapse.
    }
  }

  /// Read UI preferences once.
  ///
  /// Not at startup: the harness may not be ready, and silently falling back looks like
  /// was on, now off. Wait for session then retry.
  Future<void> _loadUiPrefs() async {
    try { await _ensureActiveSession(); } catch (_) { /* 拿不到身份也不影响读偏好 */ }
    for (var attempt = 0; attempt < 3; attempt += 1) {
      try {
        final values = await _harness.uiPrefs();
        if (!mounted) return;
        final next = values['showReasoning'] == true;
        if (next != _showReasoning) setState(() => _showReasoning = next);
        // Appearance comes along from the same file.
        // Unknown values fall back to system; a dirty field must not lock the appearance.
        final mode = switch (values['themeMode']) {
          'light' => ThemeMode.light,
          'dark' => ThemeMode.dark,
          _ => ThemeMode.system,
        };
        PupuThemeScope.maybeOf(context)?.onMode(mode);
        // Language comes with appearance in one request; unknown values fall back to
        // system.
        PupuThemeScope.maybeOf(context)?.onLocale(values['locale'] as String? ?? 'system');
        // Notifications: unset means on (DEFAULTS says on too).
        if (values['notifications'] is bool && values['notifications'] != _notificationsEnabled) {
          setState(() => _notificationsEnabled = values['notifications'] as bool);
        }
        // When on, the system permission must really be held, or notifications fail
        // silently while settings say on. Repeating is safe.
        if (_notificationsEnabled) unawaited(_native('requestNotificationAuth'));
        return;
      } catch (_) {
        // Unreadable retries shortly: the first few hundred ms after launch fail.
        await Future<void>.delayed(Duration(milliseconds: 400 * (attempt + 1)));
      }
    }
  }

  /// Notification toggle: turning it on also asks for system permission, or
  /// notifications would fail silently.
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

  /// Switch language: change the root UI first, then save; a failed save only warns.
  ///
  /// No rollback: the user already saw the change; the next launch reads the old value
  /// and they can set it again.
  Future<void> _changeLocale(String preference) async {
    PupuThemeScope.maybeOf(context)?.onLocale(preference);
    // Native dialogs (confirm, permission, file picker) have their own copy: keep them in step.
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
      // A failed save reverts the UI, or the next launch shows the old value.
      if (mounted) setState(() => _showReasoning = !value);
      _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  /// Current appearance as the stored string.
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
    // Change the UI first; no wait for the save round trip.
    PupuThemeScope.maybeOf(context)?.onMode(mode);
    try {
      await _harness.setUiPref('themeMode', value);
    } catch (_) {
      // No rollback on a failed save: it would confuse; just tell them.
      if (mounted) _toast(tr('这个设置没能保存，请再试一次。'));
    }
  }

  Future<void> _loadSpaces() async {
    if (_spacesLoading) return;
    _spacesLoading = true;
    try {
      final items = await _harness.listSpaces();
      if (!mounted) return;
      // Checked after every turn (the agent may have imported a space);
      // no setState if unchanged — a full sidebar rebuild breaks scroll.
      //
      // The fingerprint must include pinned: pinning changes neither id nor title.
      String fingerprint(List<CompanionSpace> list) => list
          .map((item) => '${item.id}\u0000${item.title}\u0000${item.pinned}\u0000${item.icon}\u0000${item.updated}')
          .join('|');
      if (fingerprint(items) == fingerprint(_spaces)) return;
      setState(() => _spaces = items);
      // Drop tabs whose space is gone, or they open blank.
      setState(_pruneSpaceTabs);
    } catch (_) {
      // Unreadable list keeps the current state; no error bar taking over the sidebar.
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
        // Set state first, notify natively async; history loads once the harness is ready.
        setState(() {
          _expanded = true;
          _chat = true;
        });
        _syncRegions();
        unawaited(_native('setExpanded', true));
        // Try once here too (the harness may already be ready); otherwise
        // _initializeHarness catches up.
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

  /// The X action also lives in UserDefaults: native reads it at click time, this
  /// side follows.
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

  /// First X: ask collapse or close; the answer goes natively and is remembered.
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
    // Cancel chooses nothing: native does nothing and remembers nothing.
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
      // Unreadable keeps the current state; don't invent one.
    }
    try {
      final remote = await _harness.remoteControl('status');
      if (!mounted) return;
      setState(() => _remoteOnline = remote['enabled'] == true);
    } catch (_) {
      // Same here: unreadable leaves it; the sidebar would rather under-report.
    }
  }

  /// Sidebar summary: connected channels only.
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
    // Sidebar says web: it may be a phone, tablet or another computer.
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

  /// Send the queue head with its attachments.
  ///
  /// Dequeue and take attachments in one step: removing first would leave the wrong ones.
  Future<void> _sendQueuedHead() async {
    if (_queued.isEmpty) return;
    final head = _queued.removeAt(0);
    await _send(head.text, true, head.attachments, head.plan, head.think);
  }

  /// Open full size in a local overlay; no window, no temp file.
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

  /// Links: external to the browser, `pupu://` to us.
  ///
  /// App actions use links because Markdown links already exist and render.
  /// A new message type would be one more renderer and history conversion.
  Future<void> _openPupuLink(String url) async {
    if (isInAppLink(url)) {
      final uri = Uri.parse(url);
      if (uri.host == 'model-setup') await _openModelSetupForm();
      return;
    }
    await _native('openExternalLink', url);
  }

  Future<void> _openModelSetupForm() async {
    // Same rule as switching model: no brain swap while working.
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

  // --- Live mode -----------------------------------------------------------

  void _onLiveEvent(Map<String, dynamic> event) {
    if (!mounted) return;
    final kind = event['kind'] as String? ?? '';
    if (kind == 'state') {
      setState(() {
        _livePhase = event['phase'] as String? ?? _livePhase;
        _liveTask = (event['task'] as String?) ?? _liveTask;
        _applyLiveCapabilities(event['capabilities']);
        if (event['running'] == false) _liveActive = false;
      });
      if (!_liveActive) unawaited(_stopNativeLive());
    } else if (kind == 'capabilities') {
      setState(() => _applyLiveCapabilities(event['capabilities']));
    } else if (kind == 'input') {
      final text = event['text'] as String? ?? '';
      if (text.isNotEmpty) {
        setState(() {
          _liveLines.add(LiveLine('user', text, at: DateTime.now()));
          _liveTask = text;
          _liveSay = '';
          _liveSayStreamId = '';
          _liveAction = '';
          _liveNotice = '';
          _liveConfirm = null;
        });
      }
    } else if (kind == 'refine') {
      final text = event['text'] as String? ?? '';
      if (text.isNotEmpty) {
        setState(() {
          _liveTask = text;
          for (var i = _liveLines.length - 1; i >= 0; i -= 1) {
            if (_liveLines[i].role == 'user') {
              _liveLines[i] = LiveLine('user', text, at: _liveLines[i].at);
              break;
            }
          }
        });
      }
    } else if (kind == 'say') {
      final text = event['text'] as String? ?? '';
      if (text.isEmpty) return;
      final delta = event['delta'] == true;
      final streamId = event['streamId'] as String? ?? '';
      setState(() {
        if (delta) {
          if (_liveSayStreamId == streamId && _liveLines.isNotEmpty && _liveLines.last.role == 'assistant') {
            _liveSay += text;
            final last = _liveLines.removeLast();
            _liveLines.add(LiveLine('assistant', '${last.text}$text', at: last.at));
          } else {
            _liveSayStreamId = streamId;
            _liveSay = text;
            _liveLines.add(LiveLine('assistant', text, at: DateTime.now()));
          }
        } else {
          _liveSayStreamId = '';
          _liveSay = text;
          _liveLines.add(LiveLine('assistant', text, at: DateTime.now()));
        }
      });
      unawaited(_liveSpeak(text));
    } else if (kind == 'audio') {
      final data = event['data'] as String? ?? '';
      final sampleRate = (event['sampleRate'] as num?)?.toInt() ?? 24000;
      if (data.isNotEmpty) unawaited(_livePlayAudio(data, sampleRate));
    } else if (kind == 'user_text') {
      final text = event['text'] as String? ?? '';
      if (text.isEmpty) return;
      final finalText = event['final'] == true;
      setState(() {
        _liveTask = text;
        if (_liveNativeUserOpen && _liveLines.isNotEmpty && _liveLines.last.role == 'user') {
          final last = _liveLines.removeLast();
          _liveLines.add(LiveLine('user', text, at: last.at));
        } else {
          _liveLines.add(LiveLine('user', text, at: DateTime.now()));
        }
        _liveNativeUserOpen = !finalText;
        _liveSay = '';
        _liveSayStreamId = '';
      });
    } else if (kind == 'assistant_text') {
      final text = event['text'] as String? ?? '';
      if (text.isEmpty) return;
      final streamId = event['streamId'] as String? ?? '';
      setState(() {
        if (_liveSayStreamId == streamId && _liveLines.isNotEmpty && _liveLines.last.role == 'assistant') {
          _liveSay += text;
          final last = _liveLines.removeLast();
          _liveLines.add(LiveLine('assistant', '${last.text}$text', at: last.at));
        } else {
          _liveSayStreamId = streamId;
          _liveSay = text;
          _liveLines.add(LiveLine('assistant', text, at: DateTime.now()));
        }
      });
    } else if (kind == 'action') {
      final command = event['command'] as String? ?? '';
      setState(() {
        _liveAction = command;
        _liveLines.add(LiveLine('action', command, at: DateTime.now()));
      });
    } else if (kind == 'done') {
      final summary = (event['summary'] as String? ?? '').trim();
      if (summary.isNotEmpty) setState(() => _liveAction = summary);
    } else if (kind == 'background') {
      final text = (event['text'] as String? ?? '').trim();
      if (text.isNotEmpty) {
        setState(() {
          _liveAction = text;
          _liveLines.add(LiveLine('action', text, at: DateTime.now()));
        });
      }
    } else if (kind == 'draw') {
      unawaited(_liveOverlay(event));
    } else if (kind == 'confirm') {
      setState(() => _liveConfirm = event);
    } else if (kind == 'confirm_resolved') {
      setState(() => _liveConfirm = null);
    } else if (kind == 'interrupt') {
      unawaited(_liveStopSpeaking());
    } else if (kind == 'notice') {
      if (event['code'] == 'LIVE_PERMISSION') {
        // Screen capture is impossible without the system grant: release the
        // microphone right away instead of staying in listening forever.
        _toast(event['text'] as String? ?? '');
        unawaited(_stopLive());
        return;
      }
      setState(() => _liveNotice = event['text'] as String? ?? '');
    }
    unawaited(_syncLiveHud());
  }

  void _handleLiveSpeech(Map<String, dynamic> event) {
    if (!mounted || !_liveActive) return;
    final type = event['type'] as String? ?? '';
    if (type == 'audio') {
      final data = event['data'] as String? ?? '';
      if (data.isNotEmpty) unawaited(_sendLiveAudio(data));
      return;
    }
    if (type == 'listening') {
      _livePartialText = '';
      _livePartialSentAt = 0;
      setState(() => _liveListening = true);
    } else if (type == 'stopped') {
      _livePartialText = '';
      _livePartialSentAt = 0;
      setState(() => _liveListening = false);
    } else if (type == 'speechStart') {
      // Remember that the user started talking over our reply, but wait for a
      // recognized partial before stopping TTS/cancelling: this avoids cutting
      // our own answer on a cough or a picked-up speaker echo.
      _livePartialText = '';
      _livePartialSentAt = 0;
      _liveBargeInPending = _liveSay.isNotEmpty;
    } else if (type == 'partial') {
      final text = (event['text'] as String? ?? '').trim();
      if (text.isNotEmpty) {
        if (_liveBargeInPending) {
          if (_looksLikeSpokenEcho(text)) {
            // Still hearing our own playback; do not interrupt ourselves.
          } else {
            _liveBargeInPending = false;
            setState(() => _liveSay = '');
            unawaited(_liveStopSpeaking());
            unawaited(_quietLiveInterrupt());
          }
        }
        unawaited(_maybeEarlyLive(text));
      }
    } else if (type == 'utterance') {
      final text = (event['text'] as String? ?? '').trim();
      _livePartialText = '';
      _livePartialSentAt = 0;
      _liveBargeInPending = false;
      if (_liveSay.isNotEmpty) {
        setState(() => _liveSay = '');
        unawaited(_liveStopSpeaking());
      }
      if (text.isNotEmpty) unawaited(_sendLive(text, fromVoice: true));
    } else if (type == 'error') {
      setState(() {
        _liveListening = false;
        _liveMicOn = false;
      });
      _toast(event['message'] as String? ?? tr('麦克风暂时不可用。'));
    }
    unawaited(_syncLiveHud());
  }

  /// Whether a partial looks like the tail of what Pupu is currently saying,
  /// which is the speaker echo returning through the microphone.
  bool _looksLikeSpokenEcho(String partial) {
    String strip(String value) => value
        .toLowerCase()
        .replaceAll(RegExp(r'[\s，。！？、,.!?;:：；“”‘’"()（）\[\]【】]'), '');
    final heard = strip(partial);
    if (heard.isEmpty) return true;
    return strip(_liveSay).contains(heard);
  }

  /// Send throttled partial transcripts to the backend. The backend decides:
  /// local scrolls start at once, other requests need its YES/NO decider, and
  /// the final transcript later refines the same task instead of running twice.
  Future<void> _maybeEarlyLive(String text) async {
    if (!_liveActive) return;
    final value = text.trim();
    if (value.isEmpty || value == _livePartialText) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _livePartialSentAt < 350) return;
    _livePartialText = value;
    _livePartialSentAt = now;
    try {
      await _harness.liveAsk(value, source: 'partial');
    } catch (_) {
      // Not accepted early: wait for the final transcript.
    }
  }

  /// Apply the backend's capability snapshot inside an existing setState.
  void _applyLiveCapabilities(dynamic raw) {
    if (raw is Map) {
      _liveScreenOn = raw['screen'] == true;
      _liveControlOn = raw['control'] == true;
    }
  }

  /// Localized phase line shown by the native system-wide HUD.
  String _livePhaseText() {
    switch (_livePhase) {
      case 'listening':
        return tr('正在聆听');
      case 'thinking':
        return tr('正在思考');
      case 'observing':
        return tr('正在观察屏幕');
      case 'acting':
        return tr('正在操作电脑');
      case 'speaking':
        return tr('正在说话');
      default:
        return tr('正在准备');
    }
  }

  Map<String, dynamic> _liveHudPayload() {
    final confirm = _liveConfirm;
    return {
      'active': _liveActive,
      'phase': _livePhase,
      'phaseLabel': _livePhaseText(),
      'task': _liveTask,
      'say': _liveSay,
      'action': _liveAction,
      'notice': _liveNotice,
      'listening': _liveListening,
      'mic': _liveMicOn,
      'screen': _liveScreenOn,
      'control': _liveControlOn,
      'languageLabel': _liveSpeechLang == 'auto'
          ? tr('自动')
          : _liveSpeechLang == 'zh'
          ? tr('中文')
          : 'EN',
      'lines': _liveLines
          .map((line) => {'role': line.role, 'text': line.text})
          .toList(growable: false),
      'confirm': confirm == null
          ? null
          : {
              'title': '${confirm['title'] ?? ''}',
              'detail': '${confirm['detail'] ?? ''}',
            },
      'labels': {
        'interrupt': tr('打断'),
        'stop': tr('退出 Live'),
        'send': tr('发送'),
        'allow': tr('允许'),
        'deny': tr('拒绝'),
        'hint': tr('直接说话，或输入一句话…'),
        'languageTip': tr('识别语言'),
        'mic': tr('麦克风'),
        'screen': tr('屏幕共享'),
        'control': tr('电脑控制'),
        'micHint': tr('开启或关闭语音输入'),
        'screenHint': tr('让 Pupu 看到当前屏幕'),
        'controlHint': tr('允许操作鼠标和键盘（会同时开启屏幕共享）'),
      },
    };
  }

  /// Mirror Live state to the native floating panel: it lives outside the
  /// app window so it stays visible while the user works in other apps.
  Future<void> _syncLiveHud() async {
    try {
      await _desktop.invokeMethod<void>('liveHudUpdate', _liveHudPayload());
    } catch (_) {
      // Previews and tests may not have the native side.
    }
  }

  /// Toggle one independent Live capability. Screen/control are enforced by the
  /// backend; mic only controls local capture and never ends the session.
  Future<void> _setLiveCapability(String capability, bool enabled) async {
    if (!_liveActive) return;
    if (capability == 'mic') {
      setState(() => _liveMicOn = enabled);
      if (enabled) {
        await _startLiveListening();
      } else {
        setState(() => _liveListening = false);
        try {
          await _desktop.invokeMethod<void>('liveListenStop');
        } catch (_) {}
      }
      unawaited(_syncLiveHud());
      return;
    }
    if (capability != 'screen' && capability != 'control') return;
    try {
      final result = await _harness.liveSetCapabilities({
        capability: enabled,
      });
      if (!mounted) return;
      setState(() => _applyLiveCapabilities(result['capabilities']));
    } catch (error) {
      if (!mounted) return;
      final message = error is StateError && error.message.isNotEmpty
          ? error.message
          : tr('没能切换这个能力，请重试。');
      _toast(message);
    }
    unawaited(_syncLiveHud());
  }

  Future<void> _quietLiveInterrupt() async {
    try {
      await _harness.liveInterrupt();
    } catch (_) {
      // The next utterance will start a fresh run anyway.
    }
  }

  /// The dedicated Live model selected in settings, if any. The key is read
  /// from Keychain at start time and never stored in UI preferences.
  Future<Map<String, dynamic>?> _resolveLiveModel() async {
    try {
      final prefs = await _harness.uiPrefs();
      final id = (prefs['liveProfileId'] as String? ?? '').trim();
      if (id.isEmpty) {
        final raw = (prefs['liveModelConfig'] as String? ?? '').trim();
        if (raw.isEmpty) return null;
        final decoded = jsonDecode(raw);
        if (decoded is! Map) return null;
        final config = Map<String, dynamic>.from(decoded);
        if (config['model'] is! String || (config['model'] as String).isEmpty) return null;
        final account = (prefs['liveModelAccount'] as String? ?? '').trim();
        final key = account.isEmpty ? null : await _harness.keyFor(account);
        if (key == null || key.isEmpty) return null;
        return {'config': config, 'key': key};
      }
      final state = await _harness.modelProfiles();
      Map<String, dynamic>? profile;
      for (final item in state['profiles'] as List? ?? const []) {
        if (item is Map && item['id'] == id) {
          profile = Map<String, dynamic>.from(item);
          break;
        }
      }
      if (profile == null) return null;
      final account = profile['account'] as String?;
      final key = account == null || account.isEmpty ? null : await _harness.keyFor(account);
      if (key == null || key.isEmpty) return null;
      final config = <String, dynamic>{};
      for (final field in ['provider', 'model', 'baseUrl', 'api']) {
        final value = profile[field];
        if (value is String && value.isNotEmpty) config[field] = value;
      }
      if (config['model'] == null) return null;
      return {'config': config, 'key': key};
    } catch (_) {
      return null;
    }
  }

  Future<void> _startLive() async {
    if (_liveActive) return;
    if (mounted == false) return;
    if (_voiceListening) await _cancelVoice();
    try {
      final liveModel = await _resolveLiveModel();
      final result = await _harness.liveStart(model: liveModel);
      if (!mounted) return;
      setState(() {
        _liveActive = true;
        _livePhase = (result['phase'] as String?) ?? 'listening';
        _liveTask = '';
        _liveSay = '';
        _liveAction = '';
        _liveNotice = '';
        _liveConfirm = null;
        _liveLines.clear();
        _liveSayStreamId = '';
        _liveBargeInPending = false;
        _liveNative = result['runtime'] == 'native';
        _liveRealtime = result['realtime'] is Map
            ? Map<String, dynamic>.from(result['realtime'] as Map)
            : null;
        _liveNativeUserOpen = false;
        _liveMicOn = true;
        _liveScreenOn = false;
        _liveControlOn = false;
        _applyLiveCapabilities(result['capabilities']);
      });
      await _configureLiveAudio();
      unawaited(_syncLiveHud());
      unawaited(_startLiveListening());
    } catch (error) {
      if (!mounted) return;
      final message = error is StateError && error.message.isNotEmpty
          ? error.message
          : tr('Live 暂时没能启动，请稍后再试。');
      _toast(message);
    }
  }

  Future<void> _cycleLiveSpeechLang() async {
    final next = switch (_liveSpeechLang) {
      'auto' => 'zh',
      'zh' => 'en',
      _ => 'auto',
    };
    setState(() => _liveSpeechLang = next);
    unawaited(_syncLiveHud());
    try {
      await _desktop.invokeMethod<void>('liveSetLanguage', next);
      if (_liveActive && _liveMicOn && !_liveListening) unawaited(_startLiveListening());
    } catch (_) {}
  }

  Future<void> _configureLiveAudio() async {
    try {
      await _desktop.invokeMethod<void>('liveSetAudioMode', {
        'mode': _liveNative ? 'native' : 'standard',
        'inputSampleRate': (_liveRealtime?['inputSampleRate'] as num?)?.toInt() ?? 16000,
        'outputSampleRate': (_liveRealtime?['outputSampleRate'] as num?)?.toInt() ?? 24000,
      });
    } catch (_) {}
  }

  Future<void> _startLiveListening() async {
    if (!_liveMicOn) return;
    try {
      await _desktop.invokeMethod<void>('liveSetLanguage', _liveSpeechLang);
      final started = await _desktop.invokeMethod<bool>('liveListenStart');
      if (!mounted) return;
      setState(() => _liveListening = started == true);
      unawaited(_syncLiveHud());
    } on MissingPluginException {
      // Preview backend without the native side.
    } on PlatformException catch (error) {
      if (!mounted) return;
      setState(() {
        _liveListening = false;
        _liveMicOn = false;
      });
      _toast(error.message ?? tr('麦克风没能开启，可以直接打字和我说话。'));
    }
  }

  Future<void> _stopNativeLive() async {
    if (mounted) {
      setState(() {
        _liveListening = false;
        _liveSay = '';
        _liveConfirm = null;
      });
    }
    unawaited(_syncLiveHud());
    try {
      await _desktop.invokeMethod<void>('liveListenStop');
      await _desktop.invokeMethod<void>('liveStopSpeaking');
      await _desktop.invokeMethod<void>('liveOverlayClear');
    } catch (_) {
      // Native side may be unavailable in previews.
    }
  }

  Future<void> _stopLive() async {
    if (mounted) {
      setState(() {
        _liveActive = false;
        _liveConfirm = null;
        _liveSay = '';
        _liveNotice = '';
        _liveSayStreamId = '';
        _liveBargeInPending = false;
        _liveNative = false;
        _liveNativeUserOpen = false;
        _liveRealtime = null;
        _liveMicOn = false;
        _liveScreenOn = false;
        _liveControlOn = false;
        _liveListening = false;
      });
    }
    unawaited(_syncLiveHud());
    await _stopNativeLive();
    try {
      await _harness.liveStop();
    } catch (_) {
      // Backend already gone.
    }
  }

  Future<void> _liveInterrupt() async {
    setState(() {
      _liveSay = '';
      _liveConfirm = null;
    });
    unawaited(_syncLiveHud());
    await _liveStopSpeaking();
    await _quietLiveInterrupt();
  }

  Future<void> _sendLive(String text, {bool fromVoice = false}) async {
    final value = text.trim();
    if (value.isEmpty || !_liveActive) return;
    try {
      await _harness.liveAsk(value, source: fromVoice ? 'voice' : 'text');
    } catch (error) {
      if (!mounted) return;
      setState(
        () => _liveNotice = error is StateError
            ? error.message
            : tr('没发出去，请再试一次。'),
      );
      unawaited(_syncLiveHud());
    }
  }

  Future<void> _confirmLive(bool approved) async {
    final id = _liveConfirm?['id'] as String?;
    if (!_liveActive || id == null || id.isEmpty) return;
    setState(() => _liveConfirm = null);
    unawaited(_syncLiveHud());
    try {
      await _harness.liveConfirm(id, approved);
    } catch (_) {
      // The backend also drops unconfirmed requests on timeout.
    }
  }

  Future<void> _liveSpeak(String text) async {
    if (_liveNative) return;
    try {
      await _desktop.invokeMethod<void>('liveSpeak', text);
    } catch (_) {
      // Speech output is best effort; the subtitle still shows.
    }
  }

  Future<void> _livePlayAudio(String data, int sampleRate) async {
    try {
      await _desktop.invokeMethod<void>('livePlayAudio', {
        'data': data,
        'sampleRate': sampleRate,
      });
    } catch (_) {}
  }

  Future<void> _sendLiveAudio(String data) async {
    try {
      await _harness.liveAudio(data);
    } catch (_) {
      // A dropped chunk is harmless; the next one continues the stream.
    }
  }

  Future<void> _liveStopSpeaking() async {
    try {
      await _desktop.invokeMethod<void>('liveStopSpeaking');
    } catch (_) {}
  }

  Future<void> _liveOverlay(Map<String, dynamic> event) async {
    final command = event['command'];
    if (command is! Map) return;
    try {
      await _desktop.invokeMethod<void>('liveOverlay', {
        'command': Map<String, dynamic>.from(command),
        'screenshot': event['screenshot'] is Map
            ? Map<String, dynamic>.from(event['screenshot'] as Map)
            : null,
        'windowBounds': event['windowBounds'] is Map
            ? Map<String, dynamic>.from(event['windowBounds'] as Map)
            : null,
      });
    } catch (_) {}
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
    // Accept both names: the old phone remote and the new web connection.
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

  /// Restore the helper model after launch.
  ///
  /// The id persists in prefs, but the key must be taken from Keychain now;
  /// otherwise it silently falls back to the main model.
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
      // Unavailable falls back to main, never blocks launch.
    }
  }

  Future<void> _initializeHarness() async {
    await _harness.initialize();
    if (mounted) await _native('notificationHandlerReady');
    // The helper key lives in backend memory only; without this it reverts to
    // main again.
    unawaited(_restoreHelperProfile());
    // Full load once the harness is ready: the startup call fetched lists only, so
    // the restored window gets history here.
    if (mounted && _expanded) {
      try {
        await _loadHistory();
      } catch (_) {
        // Failure: retry on the next activity/refresh.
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
    // Closing the card is an explicit request: always send closeChat, or the native
    // window stays as an orphan.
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

  /// Window focused: mark the open session seen, then recount badge.
  Future<void> _markCurrentSeen() async {
    final id = _selectedSession;
    if (id != null && id != _pendingDream && !_viewingTask && !_island) {
      try {
        await _harness.markSessionRead(id);
      } catch (_) {
        // A failed mark retries next time.
      }
    }
    await _refreshUnread();
  }

  /// Recount the dock badge: only from the backend's unread-session count,
  /// never summed locally.
  Future<void> _refreshUnread() async {
    if (!mounted) return;
    int total;
    try {
      total = await _harness.unreadTotal();
    } catch (_) {
      // Backend not up yet: keep the current badge, no bogus value.
      return;
    }
    if (!mounted) return;
    final was = _unreadCount;
    if (total == was) return;
    setState(() => _unreadCount = total);
    // 0 clears it. Counted by session, so no 99+ hiding real values.
    unawaited(_native('setDockBadge', total <= 0 ? null : '$total'));
    // Notify only when it grows; shrinking is you having seen it.
    if (total > was) unawaited(_notifyNewUnread());
  }

  /// Notify for newly unread sessions.
  ///
  /// Only two conditions: the switch is on, and it is not the session being watched.
  /// Watching means the person is there; another popup is noise.
  Future<void> _notifyNewUnread() async {
    if (!_notificationsEnabled) return;
    List<CompanionSession> unread;
    try {
      final catalog = await _harness.listSessions();
      // Task sessions never notify: read-only logs not even in the sidebar.
      // Results arrive as cards.
      unread = catalog.sessions
          .where((s) => s.unread > 0 && s.kind != 'task')
          .toList();
    } catch (_) {
      return;
    }
    final ids = unread.map((s) => s.id).toSet();
    for (final session in unread) {
      if (_pendingDream == session.id || _notifiedSessions.contains(session.id)) continue;
      // Only skip when watching that session in a foreground window; background
      // still notifies.
      if (session.id == _activeSessionId && _chat && _appActive) continue;
      unawaited(_native('showNotification', {
        'title': session.title.isEmpty ? 'pupu' : session.title,
        'body': tr('有新回复'),
        'sessionId': session.id,
      }));
    }
    _notifiedSessions = ids;
  }

  /// Open a session from a notification.
  ///
  /// Fetch the list once if missing (launch case).
  Future<void> _openSessionById(String id) async {
    final local = _sessions.where((s) => s.id == id).toList();
    if (local.isNotEmpty) {
      // Old notifications may carry task session ids: ignore them.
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
      /* A failed open is swallowed; no error dialog. */
    }
  }

  void _dismissNotice() {
    final notice = _notice;
    if (notice == null) return;
    setState(() => _notices.removeFirst());
    unawaited(_harness.acknowledgeNotice(notice.id));
  }

  /// Open the conversation where this notice was persisted. Dismissing the card only
  /// acknowledges the toast; the message itself stays in history.
  Future<void> _openNotice(CompanionNotice notice) async {
    if (_notice?.id == notice.id) {
      setState(() => _notices.removeFirst());
      unawaited(_harness.acknowledgeNotice(notice.id));
    }
    final id = notice.sessionId;
    if (id == null || id.isEmpty) return;
    if (id == _selectedSession && _conversation == null && !_viewingTask) {
      await _loadHistory();
      return;
    }
    final local = _sessions.where((s) => s.id == id).toList();
    if (local.isNotEmpty) {
      await _selectSession(local.first);
      return;
    }
    await _openSessionById(id);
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

  /// Decode local image bytes, null on failure; the widget fetches by id then.
  /// One undecodable image must not block the whole message.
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
    // Don't clear _planMode here: clearing the composer is part of sending, and
    // would eat this message's flag; _send closes it.
  }

  /// The mode chip inside the composer (#plan / #triple-think).
  ///
  /// Inline with the text, not a separate block: it is how this sentence is asked.
  /// Click it to remove — no tiny x to hunt for.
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

  /// The how-this-was-asked tag in history.
  /// Without it plan and triple-think look like ordinary questions.
  Widget _reasoningBlock(BuildContext context, String text) {
    final colors = PupuColors.of(context);
    // Collapsed to one line; it should not look like an answer.
    // ExpansionTile keeps its own state; a table per message id would be redundant.
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.border),
      ),
      child: Theme(
        // Drop ExpansionTile's default divider lines; they look dirty in a card.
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
            // Reasoning can be long: cap its height and scroll inside, so expanding
            // it doesn't push the answer screens down.
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 320),
              child: SingleChildScrollView(
                // Full width: children of a horizontal scroller size to content.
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
      // Tests need to tell the chip taken from the composer from the one left on
      // the bubble; only the key differs.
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

  /// Triple-think status line: round and elapsed, no draft text.
  /// Helper line: how many were sent, what each is doing.
  ///
  /// Same purpose as triple-think (show work happening). No seconds here: helper
  /// speed depends on how much it reads, and a timer would nag.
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
    // Attachments come back with text when the queue returns to the composer;
    // clear() would lose them.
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
      // Leftover buffered text must not leak into the new conversation.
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
      // No toast: the attachment row above the composer already shows it.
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

  /// Settings shows project state for the window's session, so this must expose it too.
  CompanionSession? get _activeSession {
    for (final session in _sessions) {
      if (session.id == _activeSessionId) return session;
    }
    return null;
  }

  /// Promote or update a project: one flag in the index; session files and history untouched.
  /// Can be set without opening the session first (sidebar right-click).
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
      // No toast: the settings page updates itself and an overlay would block clicks
      // for seconds.
    } catch (error) {
      if (!mounted) return;
      _toast(_projectError(error));
    }
  }

  /// Translate backend error codes into plain words.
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

  /// Pinning only changes sidebar order; refresh the list only.
  Future<void> _togglePinned(CompanionSession session) async {
    // While busy the queue would delay it, so say why instead of looking dead.
    // Same as delete: do what can be done, explain what cannot.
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

  /// Dialog for icon + folder + role, applied to the given session.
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

  /// Right-click menu for a sidebar row: session actions belong next to the row.
  Future<void> _showSessionMenu(CompanionSession session, Offset at) async {
    final isProject = session.kind == 'project';
    final choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromLTRB(at.dx, at.dy, at.dx, at.dy),
      items: [
        // Pinning only moves the row: any kind can be pinned without changing identity.
        PopupMenuItem(
          value: 'pin',
          child: Text(session.pinned ? tr("取消置顶") : tr("置顶")),
        ),
        const PopupMenuDivider(),
        // The main session only dispatches; no project identity.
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
      // Report what actually happened. "cleared" on a session with nothing to clear was a claim the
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

  /// The user clicked a card option.
  ///
  /// The card resolves and the choice is sent as an ordinary user message via _send with
  /// preset, so the draft is untouched.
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
    // A new turn started: the last plan ends here.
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
    // The user typed instead of clicking: resolve the card void, don't leave it looking clickable.
    // Don't record a fake choice.
    //
    // Any send counts (settings, shortcuts, scheduled tasks): otherwise old cards would
    // look clickable again.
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
      // Queued messages stay out of the stream until actually sent.
      //
      // Attachments queue along: previously only text queued and images vanished.
      final queuedAttachments = fromComposer
          ? List<CompanionAttachmentDraft>.from(_pendingAttachments)
          : <CompanionAttachmentDraft>[];
      if (fromComposer) _clearComposer();
      // The mode queues with the message too and is detached from the composer.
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
        // Attachments now belong to the queued message.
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
    // A queued message brings its own attachments.
    //
    // Previously attachments were sent only from the composer; queued ones never sent
    // images.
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
    // This user message carries its just-sent images.
    //
    // Without them the local text-only copy would replace the backend's image version at turn end.
    // Image-only messages carry text so they were fine.
    final userImages = <CompanionImageRef>[
      for (var i = 0; i < sending.length; i++)
        if (sending[i].mime.startsWith('image/'))
          CompanionImageRef(
            index: i,
            mimeType: sending[i].mime,
            // We already have the bytes: show it immediately.
            // Undecodable falls back to fetching by id.
            //
            bytes: _tryDecode(sending[i].bytesBase64),
          ),
    ];
    // Fix the mode before sending so the bubble wears its tag immediately; waiting for
    // a history re-read looks like the mode didn't apply.
    final sendPlan = queuedPlan ?? _planMode;
    final sendThink = !sendPlan && (queuedThink ?? _tripleThink);
    setState(() {
      if (_pendingDream == _activeSessionId) _pendingDream = null;
      _busy = true;
      // The turn starts now; set with _busy so the timer is exact.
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
      // Queued messages enter the stream too.
      //
      // Skipping fromQueue lost what was asked: the reply appeared out of nowhere.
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
    // Remove from the composer as soon as sent; it is in the stream now.
    // A real failure is shown in the message at turn end, not by stranded attachments.
    if (sending.isNotEmpty) {
      setState(() {
        _pendingAttachments.removeWhere(sending.contains);
      });
    }
    final CompanionReply response;
    // Plan belongs to this sentence only: send it (pass or fail), never leak into the next turn.
    // Always write it explicitly once: a failed plan turn may leave the flag in the backend.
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
          // Attachments were removed on send; a failed send puts them back,
          // or the chosen image vanishes behind an error.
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
          // Even on error, close the round line.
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
    // Clear the buffer only while mounted; otherwise the bytes could be re-sent by
    // mistake.
    if (mounted) _harness.stageAttachments([]);
    if (mounted) {
      setState(() {
        // Unconfirmed attachments go back at turn end so they can be retried; confirmed
        // ones stay gone.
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
      // Triple-think finished (either way): clear the round line.
      _think = null;
      _thinkTicker?.cancel();
      // Turn ended: leftover stream pieces belong to nothing.
      // Completely cleaned to empty never fires onMessage, so clear here.
      _partial = '';
      _reply = response.text;
      _mood = response.mood;
      // The full reply is here: pending pieces are part of it; sending again
      // duplicates.
      _pendingPartial.take();
      if ((_conversation == null || title == null) &&
          !_harness.sensitiveInput &&
          (_turnMessages.isEmpty || _turnMessages.last != response.text) &&
          // A react turn: this text is the emoji, already attached.
          !isReactionEcho(_thread, response.text)) {
        _thread = [..._thread, CompanionMessage('assistant', response.text)];
      }
    });
    if (response.completed && _queued.isEmpty) _completed();
    // The agent may have imported a space this turn; without re-reading the sidebar
    // shows the old list.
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
      // The mini window re-reads too (cards and reactions were written this turn);
      // no activation, so read position is untouched.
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

  /// Drop a queued message: not sent yet, so no confirmation.
  void _removeQueued(_QueuedMessage item) {
    setState(() => _queued.remove(item));
  }

  /// Take a queued message back into the composer to edit the whole text.
  void _editQueued(_QueuedMessage item) {
    setState(() {
      _queued.remove(item);
      final existing = _input.text.trim();
      _input.text = existing.isEmpty ? item.text : '${item.text}\n$existing';
      // Editing brings the images back too; a typo fix must not lose them.
      _pendingAttachments.addAll(
        restoreQueuedAttachments(item.attachments, into: _pendingAttachments),
      );
      // The mode comes back too, or a typo fix silently turns three passes into one.
      if (item.plan) _planMode = true;
      if (item.think) _tripleThink = true;
    });
    _focusInput();
  }

  /// Expand all when the queue is long; the dialog is read-only to avoid two
  /// implementations.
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
    // Stopping a turn returns queued images to the composer too.
    _pendingAttachments.addAll(
      restoreQueuedAttachments([
        for (final item in pending) ...item.attachments,
      ], into: _pendingAttachments),
    );
    // Merged into one sentence: only one mode survives — plan first, else triple-think.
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
    if (_liveActive) {
      _liveActive = false;
      unawaited(_stopNativeLive());
    }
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

  /// A reaction landed on your message; the live path may have shown an emoji bubble too.
  /// Pull it back and attach the reaction to the last user message, same as history.
  void _onReact(CompanionReact react) {
    if (!mounted) return;
    setState(() {
      _thread = foldReaction(_thread, react);
      // The mini window reads turnMessages: remove the same emoji there too.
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
      // Attach the image to this user message, or it looks lost and gets replaced at
      // turn end.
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
    // Plan/triple-think are whole-turn attributes; steering can't change them,
    // so with a mode attached Enter just queues.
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
      // A react turn: reply is the emoji, already attached above; swallow emoji-only
      // replies here.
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
  /// Notification depends on window focus, not whether the session is open: staring at
  ///
  /// it means silence; being in another app with it open is when to notify.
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
    // The large window uses the surface colour: white in light, dark grey in dark.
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
    // Jump after two frames: one frame lays out the new itemCount, the next has a real
    // maxScrollExtent; jumping once lands on pre-layout coordinates.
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
    // forceNative for explicit collapse: state may already match while the native
    // window is still open.
    if (_expanded == expanded && !forceNative) return;
    // Live now has its own system-wide floating panel, so collapsing the app
    // window no longer needs to stop the session (or touch the microphone).
    if (expanded && !_chat) await _setChat(true);
    // A failed native notify must not block Dart state; _syncRegions retries next frame.
    if (notifyNative) {
      try {
        await _native('setExpanded', expanded);
      } catch (_) {
        // Continue even if native missed it; the next setRegions puts it back on track.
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
    // Double-click rename: no longer requires the row to be selected first (first click
    //
    // is still loading); same row within 400ms.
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
    // Deliberately not blocked by _historyLoading: rename only touches local edit
    // state (_renamingSession); the row stays in edit mode across rebuilds.
    if (_busy || _harness.backgroundBusy) {
      // Say why when a turn is running instead of silently returning.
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

  /// Re-read when the backend says sessions changed (delegated work, scheduled tasks,
  /// phone messages).
  ///
  /// Only when idle and watching a session; busy turns refresh at turn end anyway.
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
    // Unopened dreams are handled by explicit open; polling must not scroll or clear unread.
    if (_pendingDream == id) return;
    final previous = _seenRevision;
    _seenRevision = revision;
    // First poll records the baseline only: startup already fetches.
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
    // Only push revision when actually writing the stream: sidebar refreshes
    // would invalidate the startup load (that's the welcome-screen stall).
    if (loadMessages) ++_historyRevision;
    final revision = _historyRevision;
    // No activate read while a turn is running: it rewrites current session / read
    // It cannot jump the queue (a running turn reads that state too), so it waits for
    // the model and times out on long replies (session list update failed).
    // While busy, fall back to a read-only preview: content shows, read position stays.
    // That is what seen counts as seen should mean anyway.
    //
    // Use _working, not just _busy: collaboration turns and background tasks also hold the backend queue.
    try {
      final catalog = await _harness.listSessions();
      if (!mounted || revision != _historyRevision) return;
      // Use the backend's busy flag, not local state: background or scheduled tasks may run
      // before the activity event arrives.
      final canActivate = allowActivate && !_working && !catalog.busy;
      final fallback = catalog.sessions.isEmpty ? null : catalog.sessions.first.id;
      final id = _viewingTask ? _selectedSession : (catalog.activeId ?? fallback);
      final wasWorking = _busy || _collaborationBusy;
      // Refresh also goes through the window: this runs every turn/activity, and a full
      // read is costly.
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
        // Deleted never comes back: an early list_sessions response may return the old
        // snapshot. Treat the local just-deleted set as truth.
        _sessions = [
          for (final each in catalog.sessions)
            if (!_deletedSessions.contains(each.id)) each,
        ];
        // The plan says what this turn is doing.
        //
        // Only the live one from the backend process; the history snapshot (page.plan) is last turn's
        // — reading it would keep a finished plan pinned to the top.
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
      // Unread cleared for this session: recount the badge.
      unawaited(_refreshUnread());
    } catch (error) {
      // Keep the real cause. Previously catch (_) swallowed it — only retry in the dark.
      // Timeout, model busy, or a corrupt session file all looked identical.
      debugPrint('[pupu] 刷新会话列表失败: $error');
      // This pass was likely queued behind the model and timed out: retry read-only.
      // Better an old snapshot than an error row in the sidebar.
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

  /// A card is valid only within its own turn.
  ///
  /// answered is memory-only, so on reload old cards would look clickable again.
  /// Cards before the latest user message count as passed; only cards after it may wait.
  void _closeCardsBeforeLatestUser() {
    for (final id in staleChoiceIds(_thread)) {
      _choicesMade.putIfAbsent(id, () => '');
    }
  }

  /// How much earlier content exists: on-screen count below total means more pages.
  bool get _hasEarlierMessages {
    final held = _thread.where((each) => each.id != null).length;
    return held < _historyTotal;
  }

  /// Load an earlier page.
  ///
  /// The list is reversed (newest at bottom), so prepending doesn't move existing items:
  /// indexes count from the end, however much is prepended.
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
    // Switching sessions resets the revision: comparing against the old one miscounts.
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
      // Only task sessions are read-only logs; normal and project sessions must be
      // marked current, or the next refresh drags the selection back.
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
      // Just opened: the backend marked it read, so recount the badge.
      unawaited(_refreshUnread());
      _scrollToLatest();
    } catch (_) {
      if (mounted) setState(() => _historyError = tr("这段会话暂时没打开，请重试。"));
    } finally {
      if (mounted) setState(() => _historyLoading = false);
    }
  }

  Future<void> _deleteSession(CompanionSession session) async {
    // While busy, block only deleting the current session: side branches do not touch
    // the running turn. Same while history loads.
    final deletingSelected = _selectedSession == session.id;
    if (session.isDefault) {
      // The main session cannot be deleted (it holds its list position): say so rather than silently returning.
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
    // Record before requesting: an early refresh could bring back a deleted row.
    _deletedSessions.add(session.id);
    // Reopening after an undo must not combine with the earlier click into a double click.
    if (_lastRowTap?.id == session.id) _lastRowTap = null;
    setState(() => _historyLoading = true);
    try {
      final confirmed = await _harness.deleteSession(session.id);
      if (!mounted) return;
      _sessionDrafts.remove(session.id);
      _sessionQuotes.remove(session.id);
      if (!deletingSelected) {
        // Not the current one: overwrite with the backend's confirmed list.
        //
        // Don't just remove the row locally: an in-flight refresh would bring it back;
        // trust the backend list.
        setState(() {
          _sessions =
              confirmed?.sessions ??
              [
                for (final each in _sessions)
                  if (each.id != session.id) each,
              ];
        });
        // The toast is informational: an error in it must not swallow the setState
        // above.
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
      // Delete failed: keep the row; drop the note.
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

  /// Titles filtered locally: the list is already in hand, no disk wait.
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
    // Debounce: scanning the disk per keystroke wastes work and nobody reads faster.
    _searchTimer = Timer(
      const Duration(milliseconds: 200),
      () => _runSearch(query),
    );
  }

  Future<void> _runSearch(String query) async {
    final epoch = ++_searchEpoch;
    try {
      final result = await _harness.searchSessions(query);
      // A slow scan may return after the query changed: only accept the last one.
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

  /// The spaces group: one row per space; collapsed leaves only the title.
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
          // Don't wrap the empty state in Flexible: it would take the remaining height
          // and centre the hint.
          if (_spaces.isEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 0, 14, 10),
              child: Text(
                tr("还没有空间，导入一个网页即可"),
                // A caption below the title; fainter than caption. Previously hint was
                // larger than the title.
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
      // Use Listener, not GestureDetector(onSecondaryTapDown): ListTile's InkWell joins
      // the gesture arena and steals right-clicks.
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
                  // Like sessions: pinned rows need a marker or nobody sees they are pinned.
                  if (space.pinned) ...[
                    const SizedBox(width: 6),
                    Text(
                      tr("置顶"),
                      style: TextStyle(fontSize: 10, color: colors.muted),
                    ),
                  ],
                  // Content changed. Clears when the space is really opened, not when the row
                  // is clicked.
                  if (space.updated && !renaming) ...[
                    const SizedBox(width: 6),
                    Container(
                      key: ValueKey('space-updated-dot-${space.id}'),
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
    // Same row within 400ms only: first click opens, second starts editing.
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

  Future<void> _manageSpacePermissions(CompanionSpace space) =>
      _native('spacePermissions', {
        'spaceId': space.id,
        'title': space.title,
        'tasks': space.tasks,
      });

  Future<void> _showSpaceMenu(CompanionSpace space, Offset at) async {
    final choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromLTRB(at.dx, at.dy, at.dx, at.dy),
      items: [
        PopupMenuItem(
          value: 'pin',
          child: Text(space.pinned ? tr("取消置顶") : tr("置顶")),
        ),
        PopupMenuItem(value: 'permissions', child: Text(tr("空间权限"))),
        const PopupMenuDivider(),
        // Rename and icon live here, like projects — no need to open it first.
        PopupMenuItem(value: 'rename', child: Text(tr("重命名"))),
        PopupMenuItem(value: 'icon', child: Text(tr("换图标"))),
        const PopupMenuDivider(),
        PopupMenuItem(value: 'remove', child: Text(tr("从空间里移除"))),
      ],
    );
    if (!mounted || choice == null) return;
    if (choice == 'permissions') {
      await _manageSpacePermissions(space);
      return;
    }
    if (choice == 'rename') {
      _beginSpaceRename(space);
      return;
    }
    if (choice == 'icon') {
      await _pickSpaceIcon(space);
      return;
    }
    if (choice == 'pin') {
      // Unavailable while working: the queue is held by the running turn, so it would
      // do nothing. Say so.
      if (_working) {
        _toast(tr("正在工作，等这一轮结束再改置顶。"));
        return;
      }
      // Previously ignored the return value (base returns false): overriding missing
      // meant right-click did nothing.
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

  /// Pick a sidebar icon: same ids and selection as the project picker.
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

  /// Open the space folder in Finder.
  ///
  /// Missing folder: say so plainly instead of the raw error.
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
    // Three choices: cancel / remove from sidebar / delete files too — default never
    //
    // touches files. Both actions offered, default safe.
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
    await _native('resetSpacePermissions', space.id);
    if (!mounted) return;
    setState(() => _closeSpaceTab(space.id));
    await _loadSpaces();
    if (choice != 'trash') return;
    // Registration is gone first, then delete the folder. A failed folder delete does
    // not restore registration.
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

  /// Entry for space page messages.
  ///
  /// Whitelist kinds only — the page is not a trusted source.
  Future<dynamic> _onSpaceMessage(MethodCall call) async {
    // The separate window closed: the embedded side can render again.
    if (call.method == 'spaceWindowClosed') {
      final id = (call.arguments as Map?)?['spaceId'] as String? ?? '';
      if (id.isNotEmpty && mounted) setState(() => _detachedSpaces.remove(id));
      return;
    }
    if (call.method == 'spaceResource') {
      final data = call.arguments as Map;
      final id = data['spaceId'] as String;
      if (_activeSpace?.id != id && !_detachedSpaces.contains(id)) return null;
      return _harness.spaceResource(
        id, data['url'] as String, data['domain'] as String, data['imageOnly'] == true, data['embed'] == true,
      );
    }
    if (call.method != 'spaceMessage') return;
    final args = call.arguments as Map?;
    final spaceId = args?['spaceId'] as String? ?? '';
    final payload = args?['payload'];
    if (spaceId.isEmpty || payload is! Map) return;
    final kind = payload['kind'] as String? ?? '';
    switch (kind) {
      case 'pupu-space/ping':
        // The page just reported presence; no reply.
        break;
      // Page pushed its current state: keep it for the next message; data, not instructions.
      case 'pupu-space/context':
        final context = payload['context'];
        if (context is! Map) return;
        final space = _spaces.where((item) => item.id == spaceId).firstOrNull;
        _harness.setSpaceContext({
          'spaceId': spaceId,
          'title': space?.title ?? '',
          'state': Map<String, dynamic>.from(context),
        });
      case 'pupu-space/run_task':
        // The page may trigger only tasks declared in the space's pupu.json, not ids of its choosing.
        final taskId = payload['taskId'] as String? ?? '';
        if (_activeSpace?.id != spaceId && !_detachedSpaces.contains(spaceId)) return;
        final space = _spaces.where((item) => item.id == spaceId).firstOrNull;
        if (space == null || !space.tasks.contains(taskId)) {
          return;
        }
        await _triggerTask(taskId);
      default:
        // Unknown kinds are dropped silently: the page is not a trusted source.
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

  /// Open a space: switch if already open.
  ///
  /// Two tabs would share storage yet look like two pages.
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

  /// Which spaces have their own window.
  ///
  /// Two WKWebViews cache localStorage separately and disagree; keep one place.
  final Set<String> _detachedSpaces = {};

  /// Detach the space into its own window.
  ///
  /// Same spaceId, same storage, so edits show in both.
  Future<void> _openSpaceInWindow(CompanionSpace space) async {
    try {
      final opened = await _desktop.invokeMethod<bool>('openSpaceWindow', {
        'spaceId': space.id,
        'path': space.path,
        'tasks': space.tasks,
        'title': space.title,
      });
      if (opened == true && mounted) {
        setState(() => _detachedSpaces.add(space.id));
      }
    } catch (_) {
      if (mounted) _toast(tr("这个窗口没能打开，稍后再试。"));
    }
  }

  /// Space tasks drawn as every day 09:00 from pupu.json's tasks whitelist; previously invisible.
  ///
  /// Unavailable hides it; it is extra info.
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
        // A whitelisted id may be gone (task deleted): skip.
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
      // Unavailable hides it; it is extra info.
    } finally {
      _spaceScheduleLoading.remove(spaceId);
    }
  }

  /// Close a tab and move the selection to a neighbour.
  ///
  /// Closing before/after current shifts the index.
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
    // Closing the current one: go left; none on the left stays in place.
    if (wasActive) _spaceTabIndex = (index - 1).clamp(0, _spaceTabs.length - 1);
    if (_spaceTabIndex >= _spaceTabs.length) _spaceTabIndex = _spaceTabs.length - 1;
  }

  /// Back to chat: hide the space view, keep all tabs.
  ///
  /// Return is not close.
  void _backToChat() {
    _spaceTabIndex = -1;
  }

  /// After the space list changes, drop tabs whose space is gone.
  ///
  /// Otherwise a removed space leaves an empty tab.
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
    // If viewing chat, stay in chat: a list refresh must not drag back into a space.
    if (wasChat) {
      _spaceTabIndex = -1;
      return;
    }
    final kept = currentId == null ? -1 : _spaceTabs.indexOf(currentId);
    // If the current one was removed: move to a neighbour, not back to the first.
    _spaceTabIndex = kept >= 0 ? kept : _spaceTabIndex.clamp(0, _spaceTabs.length - 1);
  }

  void _openSpace(CompanionSpace space) {
    setState(() => _openSpaceTab(space.id));
    // touchSpace records the fingerprint, clearing the dot; re-read the list right after.
    unawaited(_harness.touchSpace(space.id).then((_) {
      if (mounted) unawaited(_loadSpaces());
    }));
    // Re-read the manifest on open: pupu.json may have changed; swap _activeSpace
    // without disturbing the page.
    unawaited(_refreshActiveSpace(space.id));
  }

  Future<void> _refreshActiveSpace(String spaceId) async {
    try {
      await _loadSpaces();
      if (!mounted || _activeSpace?.id != spaceId) return;
      final fresh = _spaces.where((item) => item.id == spaceId).firstOrNull;
      if (fresh != null) setState(() {});
    } catch (_) {
      // Unreadable keeps the old copy.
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
      // Like other sidebar lists: stop at the end, no toast.
      physics: const ClampingScrollPhysics(),
      padding: const EdgeInsets.symmetric(horizontal: 8),
      itemCount: hits.length + (_searchResult.partial ? 1 : 0),
      itemBuilder: (context, index) {
        if (index == hits.length) {
          // Scan ran out of budget: say so rather than pretending complete.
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
              // Clicking goes to that conversation; a search box in the way is pointless.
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
      // Right-click gets its own menu: session actions beside the row, without opening
      // it first.
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onSecondaryTapDown: (details) =>
            unawaited(_showSessionMenu(session, details.globalPosition)),
        child: _sessionHistoryTileBody(session, hovered),
      ),
    );
  }

  /// Row and its small icon share one hover state; split, the icon flickers and clicks
  /// drop.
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
      // Within 80ms a pointer may enter/exit both: any later enter cancels the timer.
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
        // The icon is the only hint of session kind: channel mark, project icon.
        sessionSymbol(session),
        // WeCom's mark is dense: give it 3pt more at 15pt, others unchanged.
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
                // Project is just extra identity: a grey tag, no height or indent change.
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
                // Pinned rows need a marker or nobody sees it.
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
              // The icon has its own mouse region to keep the row hovered while entering it.
              child: MouseRegion(
                onEnter: (_) => _hoverSession(session.id, true),
                onExit: (_) => _hoverSession(session.id, false),
                child: IconButton(
                  tooltip: tr("删除会话"),
                  // Deleting another session is unrelated to a running turn; only deleting
                  // the current one needs waiting.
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
              // Project rows show the role on line two; it says more than the folder.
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
    // Sidebar lists chats only (task sessions live on the Tasks page).
    // Projects sit after the default session, before ordinary chats.
    final ordered = orderSessions([
      for (final each in _sessions)
        if (each.kind != 'task') each,
    ]);
    return Stack(
      children: [
        Row(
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
                      // Static title icon: breathing and blinking only.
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
                      // Whole row collapses: the arrow is a hint, not the only hit area.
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
                // Sessions and spaces share one Expanded; the inner list is loose so
                // spaces follow content.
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
                                  // Sidebar is fixed: clamp when the list ends (macOS bounce would
                                  // push it off-screen).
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
                      // Remote summary here, without opening settings.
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
                    // The 32pt top band double-clicks to zoom, like other Mac windows
                    // (fullSizeContentView covers the title bar).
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
                    // That 32pt band is empty anyway: the plan summary goes here.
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
    ),
      ],
    );
  }

  /// Space view: a slim toolbar + WKWebView.
  ///
  /// The toolbar is ours; every space needs the same actions.
  Widget _spaceView(CompanionSpace space) {
    final colors = PupuColors.of(context);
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
                onPressed: () => setState(_backToChat),
                icon: const PupuIcon(PupuSymbol.back, size: 16),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: _spaceTabStrip(context),
              ),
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
                  // across tabs.
                  key: ValueKey('space-${space.id}'),
                  viewType: 'pupu/space',
                  creationParams: {
                    'spaceId': space.id,
                    'path': space.path,
                    'title': space.title,
                    'tasks': space.tasks,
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

  /// Ask for a data update separately from reloading the current document.
  ///
  /// Don't spawn scripts here — one execution path via command approval.
  void _reloadActiveSpace() {
    final space = _activeSpace;
    if (space == null) return;
    // Hand it to the chat either way: with a script, run it with approval; without,
    // the model decides.
    //
    // Don't reload the page as fake progress: reloading the same file is not an update.
    final script = space.refresh;
    // Hide the view for chat, keep the tab: the user comes back to see the result.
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

  /// The plan summary on top: nothing when no plan.
  ///
  /// Hide when not running — finished or stale; keep a recent interrupted plan.
  ///
  ///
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
        // The host explains purpose first; the system prompt alone shows a stranger's name.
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
    // The mini window shows the latest turn only, but a card is waiting for an answer:
    // take the last unanswered card only.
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
      // The extra top row (highest index in the reversed list) appears only when a page stays in the backend.
      final earlier = _hasEarlierMessages;
      // Triple-think status takes the bottom row (index 0); it swaps when the final round streams.
      final thinkStep = _think;
      // Bottom status rows don't take a message slot: helpers first (lowest), triple-think above.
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
                    // Only these two: unknown mode values show nothing rather than being
                    // labelled plan.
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
                    // Reasoning goes above the answer, collapsed by default: process, not conclusion.
                    //
                    // Must check the switch here: stored reasoning still exists after turning
                    // it off.
                    if (_showReasoning &&
                        !user &&
                        message.reasoning != null &&
                        message.reasoning!.isNotEmpty)
                      _reasoningBlock(context, message.reasoning!),
                    // Sent images must be visible in the chat, not just their text.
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
                    // The reaction sits below the user message: no message slot, no text, one
                    // emoji; indented with the bubble.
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
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _notice!.sessionId == null
                    ? null
                    : () => _openNotice(_notice!),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _notice!.title,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                    ),
                    // Tell the user when later queued rows were dropped: they go to the task
                    // list, not gone.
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
          // The mini window shows the latest turn only, but a card is waiting for an
          // answer: take the last unanswered card.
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
  /// A removable small chip.
  ///
  /// Not Material's Chip (its delete icon is Icons.cancel from the icon font, which
  /// tree-shaking can strip to a box); draw our own.
  Widget _removableChip(
    String text,
    VoidCallback? onRemove, {
    bool failed = false,
  }) {
    final colors = PupuColors.of(context);
    return Container(
      // Key by text so tests can find and delete it; no duplicates at once.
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
      // Neither is sent by itself: a chip on the composer; only one at a time.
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
    // Rest only makes sense while the chat UI is open: it collapses to the resting
    // form (pet to nearest edge, island collapses chat).
    if (text == '休息一下' && (_expanded || _chat)) {
      unawaited(_restIntoShell());
      return;
    }
    unawaited(_send(text));
  }

  /// Collapse the chat to its resting form.
  /// Closing the card just closes it; rest always snaps to the nearest edge; the
  /// island only collapses.
  Future<void> _restIntoShell() async {
    if (_chat && !_expanded) {
      // Rest always snaps to the nearest edge: collapse first, then snap; settlePet
      // clears the original slot.
      await _setChat(false);
      await _settlePet();
      return;
    }
    // Collapsing the big window: force the native call even when Dart state agrees,
    // and let native placeIsland decide.
    await _setExpanded(false, forceNative: true);
    if (!mounted) return;
    if (_island) return;
    // Always snap once, even if Dart thought it was collapsed: leftover native
    // windows need it.
    await _settlePet();
  }

  /// Ask native to snap the pet to the nearest edge and sync the direction to the painter.
  Future<void> _settlePet() async {
    try {
      final info = await _desktop.invokeMapMethod<String, dynamic>('settlePet');
      if (!mounted) return;
      setState(() => _dockSide = info?['side'] as String?);
    } on MissingPluginException {
      /* No native layer in the local preview. */
    } on PlatformException {
      /* A failed snap stays where it is; don't break the collapse. */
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

  /// A queued row: index, text, edit, delete.
  ///
  /// One line, ellipsised: it may still be sent; edit returns it to the composer.
  /// Steer this queued message into the running turn.
  ///
  /// Modes can't steer (they change the whole turn); files can't either.
  /// Both disable the button so nobody finds out after clicking.
  Future<void> _steerQueued(_QueuedMessage item) async {
    final run = _run;
    if (item.plan ||
        item.think ||
        item.attachments.any((draft) => !draft.mime.startsWith('image/'))) {
      return;
    }
    if (run == null || run.sessionId == null || !_canSteer) {
      // The turn just ended: stay queued and send at the next turn.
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
                  // No black shadows on dark: use a lighter glow instead.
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
              // The bottom padding used to come from the version line; add it here
              // or the composer touches the edge.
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
                                    // Dismissing a notice only hides it; it must not be blocked by _working.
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
          // Queued messages sit above the attachments; expand only the first few so
          // the composer isn't pushed away.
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
                    const SizedBox(width: 6),
                    LivePill(
                      active: _liveActive,
                      tooltip: tr("实时协助（Live）"),
                      onPressed: () => unawaited(
                        _liveActive ? _stopLive() : _startLive(),
                      ),
                    ),
                    const SizedBox(width: 8),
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
/// The stamp under a message: the clock alone for today, "yesterday" for yesterday, then the date.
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
/// Text and identity are separate: editing only changes text and keeps the id, so a
/// queued item stays the same after a typo fix and deletes don't take neighbours with it.
class _QueuedMessage {
  _QueuedMessage(
    this.text, {
    this.attachments = const [],
    this.plan = false,
    this.think = false,
  });

  String text;

  /// Mode attached when queued.
  ///
  /// A property of the sentence, not the composer (which may change by the time it sends).
  final bool plan;
  final bool think;

  /// Attachments at queue time.
  ///
  /// Previously queued text lost its images.
  final List<CompanionAttachmentDraft> attachments;

  final int id = ++_nextQueuedId;

  static int _nextQueuedId = 0;
}

/// Batching streamed pieces per frame: same reasoning as above.
///
/// Tokens come far faster than frames; per-token setState rebuilt the whole page for
/// nothing. Batch to the next frame.
class _PartialBuffer {
  final _text = StringBuffer();

  void write(String delta) => _text.write(delta);

  /// Take the buffered text and clear the buffer.
  String take() {
    if (_text.isEmpty) return '';
    final text = _text.toString();
    _text.clear();
    return text;
  }
}

/// The full plan shown when tapping the top summary: read-only, ticks come from the model.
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
