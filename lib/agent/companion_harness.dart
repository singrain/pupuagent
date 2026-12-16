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
  });
  final String id, title, text, kind;
  final bool completed;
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

/// 一个空间：用户本地目录里的 H5 小应用（数据看板、报表、工具页）。
///
/// 只记目录路径与显示信息，不搬文件——用户继续用编辑器改，这边看到的就是最新的。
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

  /// 置顶只管位置，不改任何身份。
  final bool pinned;

  /// 空间目录内的刷新脚本相对路径。空表示没配，刷新按钮禁用。
  final String refresh;

  /// 这个空间被允许触发的定时任务。页面发 run_task 时会对照这一份，
  /// 不在这里的 id 直接丢掉。
  final List<String> tasks;

  /// 侧栏上的小图标。空表示没选过，显示默认那个。
  /// 存的是 id 不是图形：不认识的值前端会落回默认，老数据不会因此报错。
  final String icon;

  /// 打开过的空间，内容跟上次看到的不一样。
  ///
  /// 判据是目录指纹（路径 + 大小 + 修改时间），不是“定时任务跑过了”——
  /// 任务跑完但什么也没改，不该打扰用户。
  final bool updated;

  factory CompanionSpace.fromJson(Map<String, dynamic> json) => CompanionSpace(
    id: json['id'] as String? ?? '',
    title: json['title'] as String? ?? '',
    path: json['path'] as String? ?? '',
    lastOpenedAt: json['lastOpenedAt'] as String? ?? '',
    refresh: json['refresh'] as String? ?? '',
    tasks: (json['tasks'] as List? ?? const [])
        .whereType<String>()
        .toList(growable: false),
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

  /// 这条会话里还有没有没看过的新内容。会话级，1 就算有，不管里面几轮。
  final int unread;

  /// 项目会话绑定的目录。派活时它就是这一轮的授权根；空表示没绑，沿用全局授权。
  final String projectRoot;

  /// 一句话职责。派活时随任务一起给过去，也是一张卡片上唯一能说清“这个项目是干什么的”的地方。
  final String projectBrief;

  /// 项目图标 id（枚举名，空 = 默认）。存 id 不存路径也不存 emoji：它要能跨版本稳定，
  /// 也要能被后端的白名单拦下来。
  final String projectIcon;

  /// 置顶：永远排在侧栏最前面。与项目身份无关，也不影响这条会话的内容。
  final bool pinned;

  /// 非空表示这条会话来自外部渠道（企业微信/飞书），不是在本窗口里开的对话。
  final String sourceLabel;

  /// 渠道 id（`wecom` / `feishu`）。标签是给人看的文案，会跟着语言变；
  /// 图标要靠这个稳定标识来选，不能拿本地化过的文字去匹配。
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
  });
  final String role, text;

  /// 模型自己吐的思考链。只有开了「显示思考过程」、而且这一轮真的有思考时才有值。
  ///
  /// 它不是回答的一部分：渲染成气泡上方一个可折叠的块，不拼进 text——
  /// 拼进去以后，复制、搜索、下次发给模型的上下文都会把它当成回答。
  final String? reasoning;

  /// 这句话是用什么方式问的：`plan`（只出方案）或 `think`（三思）。
  /// 普通提问为 null。它只影响气泡前面那枚标签，不影响发给模型的内容。
  final String? mode;

  /// 后端给这条消息的 id。回看附图时要靠它定位（图不在消息列表里传）。
  /// 本地新发、还没落盘的消息没有 id，这时候为 null。
  final String? id;

  /// When the backend recorded this message. Null for a reply that is still streaming
  /// or for a turn built locally — we never invent a time we do not actually have.
  final DateTime? at;

  /// 这条消息带的图。只有元信息，正文按需再取：一条图近 1MB，
  /// 跟着消息列表一起传，每次轮询都会拖几百兆。
  final List<CompanionImageRef> images;

  /// 这条消息如果是「选择题」，这里带着选项；普通消息为 null。
  /// 卡片是后端写进会话的结构化内容，不是从回答文字里用正则抠出来的。
  final CompanionChoice? choice;

  /// 贴在这条用户消息上的表情。后端只存一个 emoji，不附文字：它是「看到了」的回执，
  /// 不是一条回答。挂在用户消息上而不是单独一条，因为人看到的是自己那句话下面的一个表情。
  final CompanionReact? react;

  bool get hasImages => images.isNotEmpty;

  /// 同一条消息，换上新的 id / 图。
  ///
  /// 本地新发的那条消息只知道自己写了什么文字，图和 id 都要等这一轮结束、后端落盘之后
  /// 才拿得到。拿到之后用它替换掉原来那条，而不是再追加一条，否则同一句话会在消息流里
  /// 出现两次。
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
  );

  /// 同一条消息，贴上一个表情。回看与实时走同一条规则：表情挂在用户那句话下面。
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

/// 一条选择题：问题在消息的 text 里，选项在这里。
///
/// 卡片只是省事，不是唯一入口：用户随时可以不用卡片直接打字，所以 [allowFreeText]
/// 默认就是允许。选项超过三个说明提问的人自己没想清楚，后端已经限死了。
/// 「三思」跑到第几轮了。只有轮次和耗时，没有内容：
/// 中间两轮是草稿，用户不该看到它们的字，但该知道我正在想、想了多久。
class CompanionThinkRound {
  const CompanionThinkRound({
    required this.round,
    required this.total,
    required this.phase,
    this.seconds,
  });
  final int round, total;

  /// `running`：这一轮正在想；`done`：这一轮想完了，`seconds` 是用了多少秒。
  final String phase;
  final int? seconds;

  /// 最后一轮开始想时，接下来流出来的就是正式回答——状态行该收了。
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

/// 一条贴在用户消息上的表情。只有一个 emoji，没有文字：它表示「看到了」，
/// 不是一条回答，所以不占一条消息，也不带正文。
class CompanionReact {
  const CompanionReact({required this.emoji});

  final String emoji;

  factory CompanionReact.fromJson(Map<String, dynamic> data) =>
      CompanionReact(emoji: data['emoji'] as String? ?? '');
}

/// 一页历史。
///
/// 很长的会话不像这样整份搬：一份投影后的消息列表能到 78MB，跨进程传一次、在 UI 线程反序列化
/// 一次，打开会话就卡住一阵子。窗口从最新一端算起，往上翻再要更早的一段。
class CompanionHistoryPage {
  const CompanionHistoryPage({
    required this.messages,
    required this.total,
    this.revision,
    this.plan,
  });

  final List<CompanionMessage> messages;

  /// 会话里一共有多少条，不包含前面剩下的那一大段。
  final int total;
  final String? revision;

  /// 这个会话最后一次留下的清单。没有就是 null——老会话没存过，不伪造。
  ///
  /// 它跟着历史一起来，而不是另外问一次：清单属于会话，打开会话时就该知道
  /// 它做到哪了，否则要等下一轮跑完才看得到。
  final CompanionPlan? plan;

  /// 屏幕上能看到更早的内容，只是还没取。
  bool get hasEarlier => messages.length < total;
}

/// 历史消息里的一张图：除了位置和类型，什么也不知道。
class CompanionImageRef {
  const CompanionImageRef({
    required this.index,
    this.mimeType = '',
    this.bytes,
  });

  final int index;
  final String mimeType;

  /// 本地刚发出去的那张图本身。带上它，消息一出现就能看到图，
  /// 不用等落盘拿到 id 再回头去后端取一次。从历史读回来的图没有这一项。
  final Uint8List? bytes;

  factory CompanionImageRef.fromJson(Map<String, dynamic> data) =>
      CompanionImageRef(
        index: (data['index'] as num?)?.toInt() ?? 0,
        mimeType: data['mimeType'] as String? ?? '',
      );
}

/// 真正的那张图：原始字节和类型。
class CompanionImageData {
  const CompanionImageData(this.bytes, this.mimeType);

  final Uint8List bytes;
  final String mimeType;
}

/// 任务清单里的一步。状态与引擎一致：pending / in_progress / completed / blocked。
class CompanionPlanStep {
  const CompanionPlanStep(this.step, this.status);
  final String step;
  final String status;
  bool get done => status == 'completed';
  bool get blocked => status == 'blocked';
  bool get running => status == 'in_progress';
}

/// 当前这轮做得怎么样。界面只读，不改。
class CompanionPlan {
  const CompanionPlan(this.sessionId, this.steps, {this.updatedAt});
  final String? sessionId;
  final List<CompanionPlanStep> steps;

  /// 这份清单是什么时候的。后端把上一轮的快照留着，没有这个时间戳就只能靠猜：
  /// 几个小时前就结束的活会一直显示着，还停在当时的进度。
  final DateTime? updatedAt;

  /// 清单过期了：它说的是「现在在做什么」，而现在已经不是那个时间了。
  /// 留一个小时：刚中断的未完成清单还能提醒你「有事没做完」，但不要过夜。
  bool get isStale {
    final at = updatedAt;
    if (at == null) return false;
    return DateTime.now().difference(at) > const Duration(hours: 1);
  }

  /// 现在这会儿该不该把这份清单画出来。
  ///
  /// 在跑就一定画（人要看得见进度）。不在跑时两种都收走：已经全部完了，
  /// 活儿不需要再占位置；或者隔得太久，那份清单说的已经不是现在。
  /// 刚中断的未完成清单留着，那是「还有事没做完」的提醒。
  bool shouldShow({required bool working}) {
    if (steps.isEmpty) return false;
    if (working) return true;
    return completed < total && !isStale;
  }

  int get total => steps.length;
  int get completed => steps.where((step) => step.done).length;
  int get blocked => steps.where((step) => step.blocked).length;

  /// 正在做的那条；没有就退回第一条还没做的。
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
      steps.add(CompanionPlanStep(step, entry['status'] as String? ?? 'pending'));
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

  /// 后端此刻是否还有一轮在跑。库里在跑的时候不能带 activate 读：
  /// 那次要写「当前会话 / 已读位置」，会排到模型跑完为止。
  final bool busy;

  /// 当前这轮的任务清单，没有就不显示。
  final CompanionPlan? plan;
}

/// 搜索里的一行：要么会话名字自己命中了，要么它里面某句话命中了。
///
/// 标题命中没有 [messageId] 也没有 [snippet]——UI 不能替它编一段原文预览，
/// 那是它根本没有的东西。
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

/// 一次搜索回答了什么，以及它有没有把该看的地方都看过。
class CompanionSearchResult {
  const CompanionSearchResult(this.hits, {this.partial = false});
  final List<CompanionSearchHit> hits;

  /// 扫描用完预算时是真的：可能还有没扫到的。UI 要说出来，不能装作搜完了。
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
/// UI has to say 未知 rather than map an enum it does not know onto a state the task may not be in.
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
    this.nextAttemptAt,
    this.result,
    this.resultTruncated = false,
    this.deliveryStatus,
    this.approval,
    this.target,
  });
  final String id;
  final Map<String, dynamic>? approval;

  /// 这条提醒到点发到哪儿：`{channelId: 'local'|'wecom'|'feishu', chatKey, chatType}`。
  /// 旧任务没有这个字段，缺省就是本机。
  final Map<String, dynamic>? target;

  /// 渠道 id，'local' 表示只在本机弹。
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
  final bool resultTruncated;

  /// The statuses this build knows how to label. Anything else is displayed as 未知 together with
  /// the raw value, so a new backend enum shows up as itself instead of as a plausible-but-wrong
  /// 待执行.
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
    dueAt: _taskTime(data['dueAt']),
    repeatMinutes: _taskInt(data['repeatMinutes']),
    status: data['status'] as String?,
    attempts: _taskInt(data['attempts']),
    runs: _taskInt(data['runs']),
    lastRunStatus: data['lastRunStatus'] as String?,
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

/// 一条提醒可以去的地方：本机，或某个已绑定的渠道会话。
/// 只列真能送达的，不让用户选了才发现不行。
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

  /// What the system PDF reader made of this file, when it is a PDF: either the text, or the reason
  /// there is none. It travels with the draft so the engine carries that reading instead of
  /// attempting one of its own — a local partial parse that still looks complete is exactly the bug
  /// this replaced.
  final String? pdfText;
  final String? pdfTextError;

  /// What the system's Office reader made of a Word file, in the same shape as a PDF: either the
  /// text, or the reason there is none. Carried, never re-derived here.
  final String? docxText;
  final String? docxTextError;

  /// What was read out of an Excel workbook: the cells' text, or the reason there is none. Carried
  /// like the other two, never re-derived downstream.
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
  /// 取历史消息里的一张图。返回原始字节和类型；取不到返回 null。
  ///
  /// 默认实现说“没有”：不是每个 harness 都支持回看图片，
  /// 界面要把“取不到”和“没有图”分开，不能画个空框充数。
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

  /// 界面偏好。真实实现在 pi_harness.dart，这里只是为了基类型能编译。
  Future<Map<String, dynamic>> uiPrefs() async => const {};

  /// 把分身选中的模型和它那把钥匙交给后端。
  ///
  /// 钥匙从钥匙串取，不经这里存盘：后端只放在内存，重启就没了，
  /// 下次选的时候再取一次。
  Future<void> setHelperProfile({
    required String profileId,
    String? key,
  }) async {}
  Future<Map<String, dynamic>> setUiPref(String key, Object value) async => const {};

  /// 第三方 MCP 服务器：列出、添加、移除、重连。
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

  /// 忘掉一个记下的模型设置。
  ///
  /// 只删这条记录，不动系统钥匙串里的密钥：那个按服务存，可能还被别的设置用着。
  Future<Map<String, dynamic>?> forgetModelProfile(String id) async => null;

  /// 表单式设置：一次提交全部字段，探测通过后直接切为当前模型。
  ///
  /// 返回的 map 里有 `keyAccount`，调用方要拿它把密钥写进该服务自己的槽位；
  /// 否则下次切回来又要重填。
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
  String get initialReply => '嗨，我是 pupu。点点我，或者跟我说句话。';
  String get label => '本地互动预览';
  bool get sensitiveInput => false;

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

  /// 下一条消息按「计划模式」处理：只出方案、不动手。后端读完就自己关掉——
  /// 计划只属于那一句话，不会因为忘了关而让之后每轮都变成只读。
  bool planMode = false;

  /// 下一条消息按「三思」处理：真的想三轮，只有第三轮的内容算回答。
  /// 与 [planMode] 互斥，界面层只让挂一个。同样只属于那一句话，发出去就关。
  bool tripleThink = false;

  /// 三思跑到哪一轮了。只报轮次与耗时，不带草稿内容。
  void Function(CompanionThinkRound)? onThinking;
  /// 模型自己吐出来的推理过程（流式增量）。跟上面的 onThinking 不是一个东西：
  /// 那个是「三思」的轮次通知，这个是模型思考链的正文，只用来展示。
  void Function(String)? onReasoning;
  bool get backgroundBusy => false;
  void Function()? onActivity;
  List<String> get suggestions => ['打个招呼', '开心一下', '休息一下'];
  void Function(String)? onPartial;
  void Function(String)? onAssistantMessage;
  void Function(CompanionNotice)? onNotice;
  void Function(String sessionId)? onDream;

  /// 渠道（企业微信/飞书）里开始了新的对话：侧栏需要重新读一次会话列表才能看到它。
  void Function()? onChannelSessions;
  void Function()? onChannelStatus;
  void Function(String)? onRemoteRead;
  void Function(CompanionCollaboration)? onCollaboration;

  /// 清单实时更新。模型每调一次 update_plan 就报一次，不用等这一轮结束。
  ///
  /// 只用于显示：历史里存的那份仍是切会话、重启后的权威。
  void Function(CompanionPlan)? onPlan;

  /// 分身派出去了 / 回来了。参数是每个分身在做什么；空列表表示都回来了。
  void Function(List<String>)? onHelper;
  void Function(CompanionRun)? onRun;
  void Function(CompanionGuidance)? onGuidance;

  /// 贴表情已经落在用户那条消息上了。实时的纯表情气泡（模型把表情也写成了正文）
  /// 应当在这一刻撒掉，不然同一个回应会在屏幕上出现两次。
  void Function(CompanionReact)? onReact;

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

  /// 设置本轮要带给模型的空间上下文，下次 respond 用完即清。
  ///
  /// 没走 respond 的参数是因为签名一变，几十个测试桩都要跟着改；
  /// 而这件事本来就是「临时状态」——页面报一次，下一句话带上，然后作废。
  void setSpaceContext(Map<String, dynamic>? context) {}
  Future<void> cancel() async {}
  Future<void> leaveDetail() async {}
  Future<CompanionHistory> listSessions() async =>
      const CompanionHistory([], null);

  /// 空间列表。默认空表示后端没有这个能力，不是「一个空间都没有」。
  Future<List<CompanionSpace>> listSpaces() async => const [];

  /// 导入一个目录。返回结果带 ok/error，让界面能说清楚为什么没成。
  Future<Map<String, dynamic>> addSpace({
    required String path,
    String? title,
  }) async => {'ok': false, 'error': 'UNSUPPORTED'};

  Future<bool> renameSpace(String id, String title) async => false;
  Future<bool> removeSpace(String id) async => false;
  Future<bool> setSpacePinned(String id, bool pinned) async => false;

  /// 改空间在侧栏上的小图标。传空串就是恢复默认。
  Future<bool> setSpaceIcon(String id, String icon) async => false;
  Future<void> touchSpace(String id) async {}

  /// Dock 角标用的未读总数。拿不到就是 0，不要用一个猜出来的数字冒充。
  Future<int> unreadTotal() async => 0;
  Future<void> markSessionRead(String id) async {}

  /// Channel (企业微信/飞书) bindings. Defaults describe "no such capability" instead of
  /// pretending the channel is simply disconnected, so the settings page can say which it is.
  Future<Map<String, dynamic>> channelState() async => const {'channels': []};
  Future<Map<String, dynamic>> weixin(
    String action, {String? ticket, String? verification}
  ) async => throw UnimplementedError('weixin');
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
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      throw UnimplementedError('list_tasks');

  /// 提醒可以去的地方：本机 + 已绑定的渠道会话。
  Future<List<CompanionDeliveryOption>> deliveryOptions() async => const [];

  /// 改一条任务的提醒去向。返回 false 表示后端拒绝（没有对应会话）。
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

  /// 会话有没有变。我另一头干完活会往会话里写一轮，界面靠修订号自己发现，
  /// 不用等下一次发问才刷新。返回 null 表示这个实现不提供。
  Future<String?> sessionRevision(String id) async => null;

  /// 打开会话时只取最近一窗。默认实现退回整份读取，所以不关心这件事的实现不用改。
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

  /// 返回删除之后后端的真实列表。调用方用它直接覆盖侧栏，而不是自己刨一行：
  /// 后端确认过的列表才不会被一次早晚不齐的刷新把行重新带回来。
  Future<CompanionHistory?> deleteSession(String id) async => null;
  Future<void> renameSession(String id, String title) async {}

  /// 把一条对话升格为项目（绑定目录 + 一句职责）。历史不动，只是给它一个身份。
  Future<void> setProject(
    String id, {
    String root = '',
    String brief = '',
    String icon = '',
  }) async {}

  /// 取消项目身份：会话变回普通对话，历史仍在。
  Future<void> clearProject(String id) async {}

  /// 置顶 / 取消置顶。只影响侧栏里的位置。
  Future<void> setPinned(String id, bool pinned) async {}

  /// 会话搜索：会话名字和聊过的内容一起找。后端不支持时回空，
  /// 不是「没找到」——UI 靠 partial 区分不了，所以假实现也不该假装搜过。
  Future<CompanionSearchResult> searchSessions(String query) async =>
      CompanionSearchResult.empty;

  /// 选一个目录。只为了让用户挑路径，不靠它授予全局权限。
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
