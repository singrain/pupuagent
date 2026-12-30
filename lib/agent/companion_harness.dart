import 'dart:typed_data';

enum PupuMood { idle, listen, think, happy, sleep }

class CompanionReply {
  const CompanionReply(this.text, this.mood, {this.completed = true});
  final String text;
  final PupuMood mood;
  final bool completed;
}

class CompanionNotice {
  const CompanionNotice({
    required this.id,
    required this.title,
    required this.text,
    required this.kind,
    this.completed = false,
    this.sessionId,
    this.messageId,
  });
  final String id, title, text, kind;
  final bool completed;

  /// Where this outcome was written in conversation history; absent for legacy notices.
  final String? sessionId;
  final String? messageId;
}

/// A collaboration turn runs inside one of this app's sessions but is started by an
/// external process (the Codex bridge) instead of a request from this app, so its
/// progress has to arrive as its own event.
class CompanionCollaboration {
  const CompanionCollaboration({
    required this.id,
    required this.sessionId,
    required this.phase,
    this.completed = false,
    this.text,
    this.historyText,
    this.remoteUser = false,
  });
  final bool remoteUser;
  final String id, sessionId;
  final bool completed;

  /// `start`, `delta`, `message`, `done` or `failed`.
  final String phase;
  final String? text;

  /// Exact persisted input, including its transport attribution, for history merging.
  final String? historyText;
}

/// The foreground user run that guidance may target, as announced by the backend.
class CompanionRun {
  const CompanionRun({
    required this.requestId,
    required this.sessionId,
    required this.epoch,
    this.phase = 'start',
  });
  final String requestId;
  final String? sessionId;
  final int epoch;

  /// `start` while the run is live, `ended` once the backend has released it.
  final String phase;
}

/// Lifecycle of one piece of guidance. `queued` is not `adopted`: only the SDK's own
/// user message event turns it into `adopted`, and anything left over when the run ends
/// arrives as `interrupted` so the text can be handed back instead of vanishing.
class CompanionGuidance {
  const CompanionGuidance({
    required this.phase,
    required this.guidanceId,
    required this.text,
    this.sessionId,
    this.targetRunId,
  });
  final String phase;
  final String guidanceId;
  final String text;
  final String? sessionId;
  final String? targetRunId;
}

/// The backend's answer to a steering request. `reason` is explicit on refusal so the
/// UI never silently downgrades guidance into an ordinary send.
class CompanionSteerResult {
  const CompanionSteerResult({
    required this.accepted,
    required this.reason,
    required this.duplicate,
  });
  final bool accepted;
  final String? reason;
  final bool duplicate;
}

/// A space: an H5 mini-app (dashboard, report, tool page) in a local folder.
///
/// Only path and display info are stored — files stay where they are.
class CompanionSharedSpaceStatus {
  const CompanionSharedSpaceStatus({this.attention = 0, this.boards = 0});
  final int attention;
  final int boards;

  /// Only show the shared-space entry after the user created or joined a board.
  bool get available => boards > 0;
}

class CompanionSpace {
  const CompanionSpace({
    required this.id,
    required this.title,
    required this.path,
    this.lastOpenedAt = '',
    this.refresh = '',
    this.tasks = const [],
    this.pinned = false,
    this.icon = '',
    this.updated = false,
  });

  final String id, title, path, lastOpenedAt;

  /// Pinning only moves it: identity unchanged.
  final bool pinned;

  /// Relative path of the refresh script inside the space directory; empty = none configured, refresh disabled.
  final String refresh;

  /// Scheduled tasks this space may trigger. A page's run_task is checked against this list;
  /// other ids are dropped.
  final List<String> tasks;

  /// Small sidebar icon. Empty = never chosen, default shown.
  /// Stores an id, not an image.
  final String icon;

  /// An opened space whose content differs from what was seen last time.
  ///
  /// Based on the directory fingerprint (path + size + mtime), not "a task ran":
  /// a run that changed nothing should not nag.
  final bool updated;

  factory CompanionSpace.fromJson(Map<String, dynamic> json) => CompanionSpace(
    id: json['id'] as String? ?? '',
    title: json['title'] as String? ?? '',
    path: json['path'] as String? ?? '',
    lastOpenedAt: json['lastOpenedAt'] as String? ?? '',
    refresh: json['refresh'] as String? ?? '',
    tasks: (json['tasks'] as List? ?? const []).whereType<String>().toList(
      growable: false,
    ),
    pinned: json['pinned'] == true,
    icon: json['icon'] as String? ?? '',
    updated: json['updated'] == true,
  );
}

class CompanionSession {
  const CompanionSession({
    required this.id,
    required this.title,
    this.kind = 'chat',
    this.updatedAt = '',
    this.isDefault = false,
    this.sourceLabel = '',
    this.sourceChannel = '',
    this.unread = 0,
    this.projectRoot = '',
    this.projectBrief = '',
    this.projectIcon = '',
    this.pinned = false,
  });
  final String id, title, kind, updatedAt;
  final bool isDefault;

  /// Whether this session has unseen content. Per session: 1 counts, regardless of turns.
  final int unread;

  /// Folder bound to a project session; the authorized root when delegating; empty = global grants.
  final String projectRoot;

  /// One-line role, passed along on delegation — the only place a card can say what the project is for.
  final String projectBrief;

  /// Project icon id (enum name, empty = default). An id, not a path or emoji: it must
  /// be stable across versions and checked by the backend whitelist.
  final String projectIcon;

  /// Pinned: always first in the sidebar; unrelated to project identity.
  final bool pinned;

  /// Non-null means this session came from an external channel (WeCom/Feishu).
  final String sourceLabel;

  /// Channel id (wecom / feishu). The label is localised text; the icon needs the
  /// stable id.
  final String sourceChannel;
  factory CompanionSession.fromJson(Map<String, dynamic> data) =>
      CompanionSession(
        isDefault: data['isDefault'] == true,
        id: data['id'] as String,
        title: data['title'] as String,
        kind: data['kind'] as String? ?? 'chat',
        updatedAt: data['updatedAt'] as String? ?? '',
        unread: (data['unread'] as num?)?.toInt() ?? 0,
        sourceLabel: (data['source'] as Map?)?['label'] as String? ?? '',
        sourceChannel: (data['source'] as Map?)?['channelId'] as String? ?? '',
        projectRoot: (data['project'] as Map?)?['root'] as String? ?? '',
        projectBrief: (data['project'] as Map?)?['brief'] as String? ?? '',
        projectIcon: (data['project'] as Map?)?['icon'] as String? ?? '',
        pinned: data['pinned'] == true,
      );
}

class CompanionMessage {
  const CompanionMessage(
    this.role,
    this.text, {
    this.at,
    this.id,
    this.images = const [],
    this.choice,
    this.react,
    this.mode,
    this.reasoning,
    this.scheduled = false,
  });
  final String role, text;

  /// A finished scheduled task outcome written into this conversation, not a model answer.
  final bool scheduled;

  /// Reasoning text the model emitted; non-null only when "show reasoning" is on and the turn had any.
  ///
  /// Not part of the answer: rendered as a collapsible block above the bubble, not
  /// spliced into text (copy, search and future context would treat it as the reply).
  final String? reasoning;

  /// How this message was asked: `plan` (plan only) or `think` (triple-think).
  /// Null for normal. Affects only the tag in front of the bubble.
  final String? mode;

  /// Backend id for this message — used to locate images. Locally sent messages
  /// not yet stored have none (null).
  final String? id;

  /// When the backend recorded this message. Null for a reply that is still streaming
  /// or for a turn built locally — we never invent a time we do not actually have.
  final DateTime? at;

  /// Images on this message: metadata only; bytes fetched on demand (one image ≈ 1MB).
  final List<CompanionImageRef> images;

  /// A choice card: options live here; null for normal messages.
  /// Structured content from the backend, not regexed from text.
  final CompanionChoice? choice;

  /// A reaction attached to this user message. One emoji, no text: a receipt, not an answer.
  final CompanionReact? react;

  bool get hasImages => images.isNotEmpty;

  /// Same message with a new id / images.
  ///
  /// A freshly sent message learns its id and images after the backend stores it;
  /// replace the original rather than appending a duplicate.
  CompanionMessage withImages({
    String? id,
    DateTime? at,
    List<CompanionImageRef>? images,
  }) => CompanionMessage(
    role,
    text,
    id: id ?? this.id,
    at: at ?? this.at,
    images: images ?? this.images,
    choice: choice,
    react: react,
    mode: mode,
    scheduled: scheduled,
  );

  /// Same message with a reaction attached; same rule live and on reload.
  CompanionMessage withReact(CompanionReact react) => CompanionMessage(
    role,
    text,
    id: id,
    at: at,
    images: images,
    choice: choice,
    react: react,
    mode: mode,
  );
}

/// A choice card: the question is in text, the options here.
///
/// Cards are a convenience — the user may always type. More than three options means
/// the asker had not decided (backend caps it).
/// Triple-think round number and elapsed time — no content:
/// drafts never show.
class CompanionThinkRound {
  const CompanionThinkRound({
    required this.round,
    required this.total,
    required this.phase,
    this.seconds,
  });
  final int round, total;

  /// running: thinking this round; done: finished, seconds = elapsed.
  final String phase;
  final int? seconds;

  /// When the last round starts, streaming text is the real answer — close the status line.
  bool get isFinal => round >= total;
}

class CompanionChoice {
  const CompanionChoice({
    required this.options,
    this.allowFreeText = true,
    this.multiSelect = false,
  });

  final List<CompanionChoiceOption> options;
  final bool allowFreeText;
  final bool multiSelect;

  factory CompanionChoice.fromJson(Map<String, dynamic> data) =>
      CompanionChoice(
        options: (data['options'] as List? ?? [])
            .whereType<Map>()
            .map(
              (raw) => CompanionChoiceOption.fromJson(
                Map<String, dynamic>.from(raw),
              ),
            )
            .toList(),
        allowFreeText: data['allowFreeText'] as bool? ?? true,
        multiSelect: data['multiSelect'] as bool? ?? false,
      );
}

class CompanionChoiceOption {
  const CompanionChoiceOption({
    required this.id,
    required this.label,
    this.hint = '',
  });

  final String id;
  final String label;
  final String hint;

  factory CompanionChoiceOption.fromJson(Map<String, dynamic> data) =>
      CompanionChoiceOption(
        id: data['id'] as String? ?? '',
        label: data['label'] as String? ?? '',
        hint: data['hint'] as String? ?? '',
      );
}

/// A reaction on a user message: one emoji, no text, no message slot.
class CompanionReact {
  const CompanionReact({required this.emoji});

  final String emoji;

  factory CompanionReact.fromJson(Map<String, dynamic> data) =>
      CompanionReact(emoji: data['emoji'] as String? ?? '');
}

/// One page of history.
///
/// Long sessions are not shipped whole (78MB projected); the window counts from the
/// newest end.
class CompanionHistoryPage {
  const CompanionHistoryPage({
    required this.messages,
    required this.total,
    this.windowEnd,
    this.revision,
    this.plan,
  });

  final List<CompanionMessage> messages;
  final int? windowEnd;

  /// Total messages in the session, including messages outside this page.
  final int total;
  final String? revision;

  /// The last saved plan for this session; null when none was stored.
  ///
  /// Travels with the history rather than a second request: the plan belongs to
  /// the session.
  final CompanionPlan? plan;

  /// Earlier content exists on screen, just not fetched yet.
  bool get hasEarlier => messages.length < total;
}

/// An image in a history message: position and type only.
class CompanionImageRef {
  const CompanionImageRef({
    required this.index,
    this.mimeType = '',
    this.bytes,
  });

  final int index;
  final String mimeType;

  /// The bytes of a freshly sent local image — shown immediately without waiting
  /// for an id. History reads have none.
  final Uint8List? bytes;

  factory CompanionImageRef.fromJson(Map<String, dynamic> data) =>
      CompanionImageRef(
        index: (data['index'] as num?)?.toInt() ?? 0,
        mimeType: data['mimeType'] as String? ?? '',
      );
}

/// The actual image: bytes and type.
class CompanionImageData {
  const CompanionImageData(this.bytes, this.mimeType);

  final Uint8List bytes;
  final String mimeType;
}

/// One step of a task checklist: pending / in_progress / completed / blocked.
class CompanionPlanStep {
  const CompanionPlanStep(this.step, this.status);
  final String step;
  final String status;
  bool get done => status == 'completed';
  bool get blocked => status == 'blocked';
  bool get running => status == 'in_progress';
}

/// How the current turn is doing. Read-only for the UI.
class CompanionPlan {
  const CompanionPlan(this.sessionId, this.steps, {this.updatedAt});
  final String? sessionId;
  final List<CompanionPlanStep> steps;

  /// When this plan was made. Without the timestamp old plans could not be dropped.
  final DateTime? updatedAt;

  /// Expired: it says now about a time that is gone. One hour — a just-interrupted
  /// plan may still remind, but not overnight.
  bool get isStale {
    final at = updatedAt;
    if (at == null) return false;
    return DateTime.now().difference(at) > const Duration(hours: 1);
  }

  /// Whether the plan should be drawn now: always while running; afterwards only a
  ///
  /// recent unfinished plan (a reminder that something is left).
  bool shouldShow({required bool working}) {
    if (steps.isEmpty) return false;
    if (working) return true;
    return completed < total && !isStale;
  }

  int get total => steps.length;
  int get completed => steps.where((step) => step.done).length;
  int get blocked => steps.where((step) => step.blocked).length;

  /// The step in progress, else the first not done.
  CompanionPlanStep? get current {
    for (final step in steps) {
      if (step.running) return step;
    }
    for (final step in steps) {
      if (!step.done && !step.blocked) return step;
    }
    return null;
  }

  static CompanionPlan? fromJson(Map<String, dynamic> raw) {
    final items = raw['items'];
    if (items is! List || items.isEmpty) return null;
    final steps = <CompanionPlanStep>[];
    for (final entry in items) {
      if (entry is! Map) continue;
      final step = (entry['step'] as String?)?.trim() ?? '';
      if (step.isEmpty) continue;
      steps.add(
        CompanionPlanStep(step, entry['status'] as String? ?? 'pending'),
      );
    }
    if (steps.isEmpty) return null;
    final stamp = raw['updatedAt'];
    return CompanionPlan(
      raw['sessionId'] as String?,
      steps,
      updatedAt: stamp is String ? DateTime.tryParse(stamp) : null,
    );
  }
}

class CompanionHistory {
  const CompanionHistory(
    this.sessions,
    this.activeId, {
    this.busy = false,
    this.plan,
  });
  final List<CompanionSession> sessions;
  final String? activeId;

  /// Whether the backend has a running turn; activate reads queue while so.
  final bool busy;

  /// The current turn's plan, if any.
  final CompanionPlan? plan;
}

/// A search hit: the title matched, or something said inside.
///
/// Title hits carry no messageId/snippet — the UI must not invent a preview.
class CompanionSearchHit {
  const CompanionSearchHit({
    required this.sessionId,
    required this.title,
    required this.kind,
    this.messageId,
    this.role,
    this.snippet,
    this.at,
  });

  final String sessionId;
  final String title;
  final String kind;
  final String? messageId;
  final String? role;
  final String? snippet;
  final String? at;

  bool get isTitleHit => messageId == null;

  factory CompanionSearchHit.fromJson(Map<String, dynamic> data) =>
      CompanionSearchHit(
        sessionId: data['sessionId'] as String? ?? '',
        title: data['title'] as String? ?? '',
        kind: data['kind'] as String? ?? 'chat',
        messageId: data['messageId'] as String?,
        role: data['role'] as String?,
        snippet: data['snippet'] as String?,
        at: data['at'] as String?,
      );
}

/// What one search answered, and whether it looked everywhere.
class CompanionSearchResult {
  const CompanionSearchResult(this.hits, {this.partial = false});
  final List<CompanionSearchHit> hits;

  /// True when the scan ran out of budget: there may be more. Say so, don't pretend complete.
  final bool partial;

  static const empty = CompanionSearchResult([]);

  factory CompanionSearchResult.fromJson(Map<String, dynamic> data) {
    final hits = <CompanionSearchHit>[];
    final raw = data['hits'];
    if (raw is List) {
      for (final entry in raw) {
        if (entry is Map) {
          hits.add(
            CompanionSearchHit.fromJson(Map<String, dynamic>.from(entry)),
          );
        }
      }
    }
    return CompanionSearchResult(hits, partial: data['partial'] == true);
  }
}

/// One scheduled task from the read-only `list_tasks` projection.
///
/// Everything except [id] is nullable on purpose. The backend whitelists what it exposes, and the
/// UI has to say unknown rather than map an enum it does not know onto a state the task may not be in.
/// [attempts] stays null when the backend reports no number — filling in 0 would look like a
/// statement about the task.
/// [runs] is the honest count of how many times this task actually ran. A repeating task resets
/// [attempts] for each occurrence's retry budget, so attempts alone cannot tell "never ran" from
/// "ran and failed every day" — which is exactly how a daily failure looked like a task that
/// never started.
class CompanionTask {
  const CompanionTask({
    required this.id,
    this.kind,
    this.title,
    this.text,
    this.dueAt,
    this.repeatMinutes,
    this.status,
    this.attempts,
    this.runs,
    this.lastRunStatus,
    this.history = const [],
    this.canTrigger = false,
    this.canResend = false,
    this.dueRevision,
    this.nextAttemptAt,
    this.result,
    this.resultTruncated = false,
    this.deliveryStatus,
    this.approval,
    this.target,
  });
  final String id;
  final Map<String, dynamic>? approval;

  /// Where this reminder goes: {channelId: local|wecom|feishu, chatKey, chatType}.
  /// Old tasks lack the field → local.
  final Map<String, dynamic>? target;

  /// Channel id; local = popup on this machine only.
  String get targetChannelId => (target?['channelId'] as String?) ?? 'local';
  final String? kind,
      title,
      text,
      status,
      lastRunStatus,
      result,
      deliveryStatus;
  final DateTime? dueAt, nextAttemptAt;
  final int? repeatMinutes, attempts, runs;
  final bool canTrigger, canResend;
  final String? dueRevision;
  Map<String, dynamic> get occurrence => {
    'runs': runs ?? 0,
    'dueAt': dueRevision ?? dueAt?.toUtc().toIso8601String(),
  };
  final bool resultTruncated;
  final List<Map<String, dynamic>> history;

  bool get repeatedFailure {
    final runs = history.where((run) => run['status'] != 'retrying').take(2);
    return runs.length == 2 && runs.every((run) => run['status'] == 'failed');
  }

  /// The statuses this build knows how to label. Anything else is displayed as unknown together with
  /// the raw value, so a new backend enum shows up as itself instead of as a plausible-but-wrong
  /// pending.
  static const Set<String> knownStatuses = {
    'running',
    'pending',
    'completed',
    'failed',
    'cancelled',
    'waiting_approval',
    'waiting_environment',
    'needs_verification',
    'budget_exhausted',
  };

  factory CompanionTask.fromJson(Map<String, dynamic> data) => CompanionTask(
    id: data['id'] as String? ?? '',
    kind: data['kind'] as String?,
    title: data['title'] as String?,
    text: data['text'] as String?,
    canTrigger: data['canTrigger'] == true,
    canResend: data['canResend'] == true,
    dueRevision: data['dueAt'] is String ? data['dueAt'] as String : null,
    dueAt: _taskTime(data['dueAt']),
    repeatMinutes: _taskInt(data['repeatMinutes']),
    status: data['status'] as String?,
    attempts: _taskInt(data['attempts']),
    runs: _taskInt(data['runs']),
    lastRunStatus: data['lastRunStatus'] as String?,
    history:
        (data['history'] as List?)
            ?.whereType<Map<String, dynamic>>()
            .toList() ??
        const [],
    nextAttemptAt: _taskTime(data['nextAttemptAt']),
    result: data['result'] as String?,
    resultTruncated: data['resultTruncated'] == true,
    deliveryStatus: data['deliveryStatus'] as String?,
    approval: data['approval'] is Map
        ? Map<String, dynamic>.from(data['approval'] as Map)
        : null,
    target: data['target'] is Map
        ? Map<String, dynamic>.from(data['target'] as Map)
        : null,
  );
}

/// Where a reminder may go: local, or a bound channel session — only deliverable
/// ones are listed.
class CompanionDeliveryOption {
  const CompanionDeliveryOption({
    required this.channelId,
    this.chatKey = '',
    this.chatType = '',
    this.label = '',
  });
  final String channelId;
  final String chatKey;
  final String chatType;
  final String label;

  bool get isLocal => channelId == 'local';

  factory CompanionDeliveryOption.fromJson(Map<String, dynamic> data) =>
      CompanionDeliveryOption(
        channelId: data['channelId'] as String? ?? 'local',
        chatKey: data['chatKey'] as String? ?? '',
        chatType: data['chatType'] as String? ?? '',
        label: data['label'] as String? ?? '',
      );
}

/// One page of tasks. `scope` is descriptive only: 'current' means the scheduler's live set, which
/// is not the same thing as an archive of everything that ever ran.
class CompanionTaskPage {
  const CompanionTaskPage({
    this.tasks = const [],
    this.total = 0,
    this.nextOffset,
    this.now,
    this.scope = 'current',
  });
  final List<CompanionTask> tasks;
  final int total;
  final int? nextOffset;
  final DateTime? now;
  final String scope;

  factory CompanionTaskPage.fromJson(Map<String, dynamic> data) =>
      CompanionTaskPage(
        tasks: (data['tasks'] as List? ?? const [])
            .whereType<Map>()
            .map(
              (item) => CompanionTask.fromJson(Map<String, dynamic>.from(item)),
            )
            .toList(),
        total: _taskInt(data['total']) ?? 0,
        nextOffset: _taskInt(data['nextOffset']),
        now: _taskTime(data['now']),
        scope: data['scope'] as String? ?? 'current',
      );
}

/// ISO strings arrive as text; an unparseable one becomes null instead of a guessed time.
DateTime? _taskTime(Object? value) =>
    value is String ? DateTime.tryParse(value) : null;

int? _taskInt(Object? value) => value is num ? value.toInt() : null;

/// One attachment staged for the next message. Each keeps its own status so a failure is
/// never collapsed into one vague sentence, and removing one only touches the local draft
/// list — never anything already written into the session.
class CompanionAttachmentDraft {
  CompanionAttachmentDraft({
    required this.name,
    required this.mime,
    required this.bytesBase64,
    String? id,
    this.pdfText,
    this.pdfTextError,
    this.docxText,
    this.docxTextError,
    this.xlsxText,
    this.xlsxTextError,
  }) : id = id ?? 'att-${_nextDraftId()}';

  /// Stable identity for this attachment. Names are not identities: two files can share one, and a
  /// same-named draft can appear while a send is in flight, which is how a per-item result used to
  /// rewrite the wrong draft.
  final String id;

  static int _draftCounter = 0;
  static int _nextDraftId() => ++_draftCounter;

  final String name;
  final String mime;
  final String bytesBase64;

  /// Keep the shared reader's text or refusal with the draft, including during steering.
  final String? pdfText;
  final String? pdfTextError;

  final String? docxText;
  final String? docxTextError;

  final String? xlsxText;
  final String? xlsxTextError;

  /// pending → sending → sent, or failed together with a real [reason].
  String status = 'pending';
  String? reason;

  bool get isPending => status == 'pending';
  bool get isFailed => status == 'failed';

  Map<String, Object?> toJson() => {
    'id': id,
    'name': name,
    'mime': mime,
    'bytesBase64': bytesBase64,
    if (pdfText != null) 'pdfText': pdfText,
    if (pdfTextError != null) 'pdfTextError': pdfTextError,
    if (docxText != null) 'docxText': docxText,
    if (docxTextError != null) 'docxTextError': docxTextError,
    if (xlsxText != null) 'xlsxText': xlsxText,
    if (xlsxTextError != null) 'xlsxTextError': xlsxTextError,
  };
}

/// The presentation only depends on this contract. Model/tool adapters come later.
abstract class CompanionHarness {
  /// Fetch an image from a history message: bytes and type, null if missing.
  ///
  /// The default implementation says none: not every harness can. UI must tell
  /// missing from no-image.
  Future<CompanionImageData?> messageImage(
    String sessionId,
    String messageId, {
    int index = 0,
  }) async => null;

  Future<Map<String, dynamic>> abilityControl({
    String action = 'list',
    String? id,
    bool? enabled,
    int? revision,
    bool confirmImpact = false,
  }) async => {'revision': 0, 'items': <dynamic>[]};

  /// Live mode: real-time voice/text assistant. Defaults are no-ops so preview
  /// backends and test fakes keep compiling.
  Future<Map<String, dynamic>> liveStart({Map<String, dynamic>? model}) async =>
      {'running': false, 'runtime': 'standard'};
  Future<Map<String, dynamic>> liveStop() async => {'running': false};
  Future<Map<String, dynamic>> liveAsk(
    String text, {
    String source = 'text',
  }) async => {'accepted': false};
  Future<void> liveInterrupt() async {}
  Future<void> liveConfirm(String confirmId, bool approved) async {}
  Future<void> liveAudio(String data) async {}
  Future<Map<String, dynamic>> liveSetCapabilities(
    Map<String, dynamic> capabilities,
  ) async => {
    'capabilities': {'screen': false, 'control': false},
  };

  /// UI preferences. Real implementation in pi_harness.dart; this only keeps the base type compiling.
  Future<Map<String, dynamic>> uiPrefs() async => const {};

  /// Hand the helper's chosen model and its key to the backend.
  ///
  /// The key comes from Keychain and is kept in memory only.
  Future<void> setHelperProfile({
    required String profileId,
    String? key,
  }) async {}

  /// Connect a dedicated native realtime model for Live only.
  Future<Map<String, dynamic>?> createLiveModel({
    required String provider,
    required String model,
    required String key,
    String? baseUrl,
    String? api,
    String? realtimeProvider,
  }) async => null;
  Future<Map<String, dynamic>> setUiPref(String key, Object value) async =>
      const {};

  /// Third-party MCP servers: list, add, remove, reconnect.
  Future<Map<String, dynamic>> mcpControl({
    String action = 'list',
    String? id,
    String? title,
    Map<String, dynamic>? source,
    String? query,
    String? name,
  }) async => {'servers': <dynamic>[]};
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async => {'enabled': false};

  /// The remembered model setups, with exactly one marked as `current`.
  ///
  /// Defaults to empty so the preview backend and every test fake keep compiling without a
  /// model page; an empty list simply means there is nothing to switch between.
  Future<Map<String, dynamic>> modelProfiles({
    String action = 'list',
    String? id,
  }) async => {'current': null, 'profiles': <dynamic>[]};

  Future<Map<String, dynamic>> discoverModels({
    required String provider,
    required String baseUrl,
    required String key,
    String? api,
  }) async => {'models': <String>[]};

  /// Forget a remembered model profile.
  ///
  /// Only the record goes, not the Keychain key (shared per service).
  Future<Map<String, dynamic>?> forgetModelProfile(String id) async => null;

  /// Form setup: submit every field, switch to the model after the probe passes.
  ///
  /// The returned map has keyAccount for storing the key in that service's slot.
  Future<Map<String, dynamic>?> createModelProfile({
    required String provider,
    required String model,
    required String key,
    String? baseUrl,
    String? api,
  }) async => null;

  /// Switches to a remembered setup. The key has to come from the caller because only the app
  /// process can read the system keychain; returns null when the service rejects it.
  Future<Map<String, dynamic>?> switchModel(String id, String key) async =>
      null;

  /// The key filed under one service, or null when none was ever stored for it.
  Future<String?> keyFor(String account) async => null;
  String? recoveredDraft;
  String get initialReply => '嗨，我是 pupu。点点我，或者跟我说句话。';
  String get label => '本地互动预览';
  bool get sensitiveInput => false;
  bool get configuringModel => sensitiveInput;

  /// Per-item delivery of the attachments of the last send, as decided by the backend that
  /// actually built the request: `name`, `delivered`, and a `reason` when it was not. The UI must
  /// read this instead of inferring delivery from the turn's completion — a turn can finish
  /// cleanly while an attachment never reached the model.
  void Function(List<Map<String, Object?>> results)? onAttachmentResult;

  /// Whether the running model actually accepts images, as declared by the runtime's own
  /// model metadata (the single capability computation the backend already owns). False
  /// whenever that is unknown, so the UI can never claim to have seen an image.
  bool get imageInputSupported => false;

  /// Stages attachments for the next send. Deliberately separate from `respond`: every fake
  /// backend in the tests implements that signature, and widening it for one feature would
  /// break all of them for no gain. Replaces the previous staging rather than appending.
  void stageAttachments(List<CompanionAttachmentDraft> drafts) {}

  /// Next message runs in plan mode (plan only). The backend clears it after reading —
  /// one sentence only.
  bool planMode = false;

  /// Next message runs triple-think: three real passes, only the third counts.
  /// Mutually exclusive with [planMode]; one sentence only.
  bool tripleThink = false;

  /// Current triple-think round. Round and elapsed only, no draft text.
  void Function(CompanionThinkRound)? onThinking;

  /// Model reasoning stream (deltas). Not onThinking: that one is the triple-think
  /// round notice; this is the reasoning text for display.
  void Function(String)? onReasoning;
  bool get backgroundBusy => false;
  void Function()? onActivity;
  List<String> get suggestions => ['打个招呼', '开心一下', '休息一下'];
  Future<Object?> Function(String operation, [Map? detail])? onWindowsAction;
  void Function(String)? onPartial;
  void Function(String)? onAssistantMessage;
  void Function(CompanionNotice)? onNotice;
  void Function(String sessionId)? onDream;

  /// Shared-space mention or approval state changed: refresh the sidebar dot.
  void Function()? onSharedSpace;

  /// A new conversation started in a channel (WeCom/Feishu): the sidebar must re-read the list.
  void Function()? onChannelSessions;
  void Function()? onChannelStatus;
  void Function(String)? onRemoteRead;
  void Function(CompanionCollaboration)? onCollaboration;

  /// Plan pushed live on every update_plan, without waiting for the turn to end.
  ///
  /// Display only; history stays authoritative.
  void Function(CompanionPlan)? onPlan;

  /// Helpers dispatched / returned: what each is doing; an empty list means all back.
  void Function(List<String>)? onHelper;
  void Function(CompanionRun)? onRun;
  void Function(CompanionGuidance)? onGuidance;

  /// A reaction has landed on the user's message: a streamed emoji-only bubble
  /// should be dropped so the response shows once.
  void Function(CompanionReact)? onReact;

  /// Live mode events (state, transcript, spoken lines, pointer drawings, confirms).
  void Function(Map<String, dynamic>)? onLive;

  /// The backend process went away (exit, stream end, watchdog or connection error).
  /// The UI returns un-adopted guidance exactly once and releases the binding; the
  /// harness never replays tasks or commands on its own.
  void Function()? onTransportLost;

  /// Queues literal guidance into the announced foreground run. Backends that cannot
  /// steer answer with an explicit refusal rather than sending anything.
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async => const CompanionSteerResult(
    accepted: false,
    reason: 'NOT_SUPPORTED',
    duplicate: false,
  );
  Future<void> acknowledgeNotice(String id) async {}

  /// Suspends or resumes the run's timers for a machine sleep. `phase` is only 'sleep'
  /// or 'wake'; anything else is ignored. [generation] is the native event sequence
  /// number, forwarded so the backend can reject a stale or repeated event too. Backends
  /// that cannot pause answer with partial coverage instead of pretending the whole chain
  /// was suspended.
  Future<void> setLifecycle(String phase, {int? generation}) async {}

  /// Reclaims the attachment bytes of one session and reports what actually happened
  /// (cleared / reclaimedBytes / partial), so the UI can state the truth instead of assuming
  /// success. Never touches anything at the provider.
  Future<Map<String, Object?>> clearAttachments(String sessionId) async =>
      const {};

  Future<List<CompanionAttachmentDraft>> droppedAttachments(
    List<String> paths,
  ) async => const [];

  /// Stages attachments chosen through the native panel. Returns drafts for the caller to
  /// show; whether they can actually be used is decided against the runtime's declared
  /// modality by the caller, never assumed here.
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => const [];

  /// Attachments sitting on the system pasteboard, for ⌘V on the composer. Text is not included.
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async =>
      const [];
  Future<void> initialize() async {}
  Future<List<String>> listFolders() async => [];
  Future<List<String>?> addFolders() async => null;
  Future<List<String>> removeFolder(String path) async => [];
  Future<CompanionReply> respond(String message);

  /// Space context for the next respond call, cleared after use.
  ///
  /// Temporary state by design; the signature was not changed to avoid touching dozens of test stubs.
  void setSpaceContext(Map<String, dynamic>? context) {}
  Future<void> cancel() async {}
  Future<void> leaveDetail() async {}
  Future<CompanionHistory> listSessions() async =>
      const CompanionHistory([], null);

  /// Space list. An empty default means the backend lacks the capability, not "no spaces".
  Future<List<CompanionSpace>> listSpaces() async => const [];

  /// Unread mentions, pending requests, and whether any shared board exists.
  Future<CompanionSharedSpaceStatus> sharedSpaceStatus() async =>
      const CompanionSharedSpaceStatus();

  /// Import a directory; the result carries ok/error so the UI can explain.
  Future<Map<String, dynamic>> addSpace({
    required String path,
    String? title,
  }) async => {'ok': false, 'error': 'UNSUPPORTED'};

  Future<String> localSpaceUrl(String id) async => throw UnsupportedError(id);
  Future<bool> renameSpace(String id, String title) async => false;
  Future<bool> removeSpace(String id) async => false;
  Future<Map<String, dynamic>?> spaceResource(
    String id,
    String url,
    String domain,
    bool imageOnly,
    bool embed,
  ) async => null;

  Future<bool> setSpacePinned(String id, bool pinned) async => false;

  /// Change a space's sidebar icon; empty string restores the default.
  Future<bool> setSpaceIcon(String id, String icon) async => false;
  Future<void> touchSpace(String id) async {}

  /// Total unread for the dock badge; 0 when unavailable — never a guessed number.
  Future<int> unreadTotal() async => 0;
  Future<void> markSessionRead(String id) async {}

  /// Channel (WeCom/Feishu) bindings. Defaults describe "no such capability" instead of
  /// pretending the channel is simply disconnected, so the settings page can say which it is.
  Future<Map<String, dynamic>> channelState() async => const {'channels': []};
  Future<Map<String, dynamic>> weixin(
    String action, {
    String? ticket,
    String? verification,
  }) async => throw UnimplementedError('weixin');
  Future<void> channelConnect({
    required String botId,
    required String secret,
  }) async => throw UnimplementedError('channelConnect');
  Future<void> channelDisconnect({bool forget = false}) async =>
      throw UnimplementedError('channelDisconnect');

  /// The scheduler's live task set, read-only.
  ///
  /// The default throws rather than answering with an empty page: a backend that does not have
  /// this interface is not a backend with no tasks, and the page must be able to say the former.
  Future<void> taskAction(
    String action, {
    String? taskId,
    Map<String, dynamic>? decision,
  }) async => throw UnimplementedError('task_approval');
  Future<List<Map<String, dynamic>>> windowsJobs({String? stop}) async =>
      const [];

  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      throw UnimplementedError('list_tasks');

  /// Where a reminder may go: local + bound channel sessions.
  Future<List<CompanionDeliveryOption>> deliveryOptions() async => const [];

  /// Change a task's reminder destination; false when the backend refuses (no such session).
  Future<bool> setTaskChannel(
    String taskId,
    String channelId, {
    String chatKey = '',
  }) async => false;
  Future<List<Map<String, dynamic>>> listMemories({String query = ''}) async =>
      throw UnimplementedError('list_memories');
  Future<Map<String, dynamic>> memorySource(String id) async =>
      throw UnimplementedError('memory_source');
  Future<void> editMemory(
    String id,
    int revision,
    String action, {
    String? text,
    String? scope,
    bool? pinned,
  }) async => throw UnimplementedError('edit_memory');
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => [];

  /// Whether sessions changed: work finished elsewhere writes a turn; the revision
  /// number lets the UI notice without waiting. null = unsupported.
  Future<String?> sessionRevision(String id) async => null;

  Future<CompanionHistoryPage> openEarlierWindow(String id, int before) async =>
      const CompanionHistoryPage(messages: [], total: 0);

  Future<CompanionHistoryPage> openSearchHit(String id, String messageId) =>
      openSessionWindow(id, activate: true, limit: 100);

  Future<CompanionHistoryPage> openSessionWindow(
    String id, {
    bool activate = false,
    int limit = 300,
    int offset = 0,
  }) async {
    final messages = await openSession(id, activate: activate);
    return CompanionHistoryPage(messages: messages, total: messages.length);
  }

  Future<CompanionSession?> newSession() async => null;

  /// Returns the backend's real list after deletion; callers overwrite the sidebar rather
  /// than removing a row locally.
  Future<CompanionHistory?> deleteSession(String id) async => null;
  Future<void> renameSession(String id, String title) async {}

  /// Promote a chat to a project (folder + one-line role). History untouched.
  Future<void> setProject(
    String id, {
    String root = '',
    String brief = '',
    String icon = '',
  }) async {}

  /// Drop project identity: back to a normal chat, history kept.
  Future<void> clearProject(String id) async {}

  /// Pin / unpin: affects sidebar position only.
  Future<void> setPinned(String id, bool pinned) async {}

  /// Session search: titles and what was said. Empty when unsupported — not "not found".
  Future<CompanionSearchResult> searchSessions(String query) async =>
      CompanionSearchResult.empty;

  /// Pick a directory: for the path only, not a global grant.
  Future<String?> pickBackupFolder() => pickFolder();
  Future<Map<String, dynamic>> portableBackup(
    String folder,
    String vault,
    bool restore, {
    List<String> include = const [],
  }) async => throw UnsupportedError('backup');
  Future<String?> pickFolder() async => null;
  Future<void> restoreSession(String id) async {}
  void dispose() {}
}

/// A local interaction preview, with no model, network, or persistent memory.
class PreviewHarness extends CompanionHarness {
  String? _name;

  @override
  Future<CompanionReply> respond(String message) async {
    await Future<void>.delayed(const Duration(milliseconds: 900));
    final name = RegExp(r'^(?:我叫|叫我)\s*(.{1,16})$').firstMatch(message.trim());
    if (name != null) {
      _name = name.group(1);
      return CompanionReply('好呀，$_name。这个会话里，我记住你的名字啦。', PupuMood.happy);
    }
    if (message.contains('休息') || message.contains('睡')) {
      return const CompanionReply('好，我眯一会儿。点点我就能叫醒我。', PupuMood.sleep);
    }
    if (message.contains('开心') || message.contains('谢谢')) {
      return const CompanionReply('收到！给你一个小小的快乐弹跳。', PupuMood.happy);
    }
    if (message.contains('名字') && _name != null) {
      return CompanionReply('你是 $_name，我是 pupu。', PupuMood.happy);
    }
    if (message.contains('你好') || message.contains('招呼')) {
      return CompanionReply(
        '${_name == null ? '嗨' : '嗨，$_name'}，我是 pupu。很高兴待在你身边。',
        PupuMood.happy,
      );
    }
    return const CompanionReply(
      '我听到啦。这一版先体验我的动作和互动，还没有接入大模型或任务执行。试试「叫我小明」，或者让我开心一下？',
      PupuMood.listen,
    );
  }
}
