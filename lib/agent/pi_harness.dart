import '../l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

import 'companion_harness.dart';
import 'connection_watchdog.dart';
import 'desktop_host.dart';
import 'windows_shell.dart';

/// PI runs behind a line-based host boundary; app-owned data and Keychain stay
/// separate from the model provider and from PI's global configuration.
/// The line sent to the harness for one request.
///
/// The envelope wins over the arguments. A method that happens to take an `id` of its own — the
/// model list does — would otherwise ship its own id as the request id, and the reply would arrive
/// addressed to nobody: the call then sits until it times out for no visible reason.
Map<String, dynamic> harnessEnvelope(
  int id,
  String method,
  String? locale,
  Map<String, Object?> args,
) => {...args, 'id': id, 'method': method, 'locale': locale};

/// The failure a reply carries, keeping the backend's own code.
///
/// Pages tell "a turn is running" from "that key no longer works" by reading this code. Wrapping
/// every failure in one fixed sentence made those cases indistinguishable, so a switch refused
/// because Pupu was busy was reported as an expired key.
StateError harnessFailure(Object? reason) {
  final text = reason is String ? reason.trim() : '';
  return StateError(text.isEmpty ? 'harness request failed' : text);
}

class PiHarness extends CompanionHarness {
  PiHarness({DesktopHost? host}) : host = host ?? DesktopHost.current;

  final DesktopHost host;
  static const _data = MethodChannel('pupu/data');
  Process? _process;
  ConnectionWatchdog? _watchdog;
  Timer? _healthProbe;

  /// True between a native sleep and its wake. The probe callback checks this too: a timer
  /// that was already queued still runs after a pause.
  bool _sleeping = false;
  final _commandIds = <String>{};
  final _desktopIds = <String>{};
  final _codexIds = <String>{};
  bool _codexBusy = false;
  void _cancelDesktopPrompts({bool includeCodex = false}) {
    for (final id in {..._desktopIds, if (includeCodex) ..._codexIds}) {
      unawaited(
        _data
            .invokeMethod<void>('desktopCancel', {'requestId': id})
            .catchError((_) {}),
      );
    }
  }

  void _connectionLost(Process running) {
    if (!identical(_process, running)) return;
    _watchdog?.dispose();
    _healthProbe?.cancel();
    for (final id in _commandIds.toList()) {
      unawaited(
        _data
            .invokeMethod<void>('cancelCommand', {'commandId': id})
            .catchError((_) {}),
      );
    }
    _cancelDesktopPrompts(includeCodex: true);
    running.kill();
    _process = null;
    _initializing = null;
    _backgroundBusy = false;
    _codexBusy = false;
    // Release the suppressor with the process: a dead transport must not keep the app
    // marked as busy, and a later run acquires its own token again.
    unawaited(_holdActivity(false, running));
    _failRequests();
    // Un-adopted guidance returns exactly once, then the binding is released. The UI
    // never has to guess, and nothing is replayed on reconnect.
    if (!_disposed) {
      for (final orphan in _unadopted.values.toList()) {
        onGuidance?.call(
          CompanionGuidance(
            phase: 'interrupted',
            guidanceId: orphan.guidanceId,
            text: orphan.text,
            sessionId: orphan.sessionId,
            targetRunId: orphan.targetRunId,
          ),
        );
      }
      _unadopted.clear();
      _adopted.clear();
      _interrupted.clear();
      onRun?.call(
        CompanionRun(requestId: '', sessionId: null, epoch: 0, phase: 'ended'),
      );
      onTransportLost?.call();
    }
  }

  final _pending = <int, Completer<Map<String, dynamic>>>{};
  int _sequence = 0;
  int? _activeSend;
  bool _disposed = false;
  // Guidance this client queued and has not seen adopted. It is the idempotency record:
  // on transport loss each entry is emitted as `interrupted` exactly once, then dropped.
  final _unadopted = <String, CompanionGuidance>{};
  // Adoption can be observed before the steer ACK is processed, so adoptions are also
  // remembered on their own: recording a guidance that is already adopted is a no-op.
  final _adopted = <String>{};
  // `interrupted` is terminal too: the text has been handed back once already, so a
  // later disconnect must not return it a second time, and a late ACK must not re-record it.
  final _interrupted = <String>{};
  bool _sensitive = false;

  /// Mirrors the backend's single capability computation. Starts false and only becomes true
  /// when the backend says so, so an unknown model is treated as text-only rather than hopefully.
  bool _imageInputSupported = false;
  String? _stage;
  @override
  bool get configuringModel => _stage != null || sensitiveInput;
  bool _cancelled = false;
  bool _backgroundBusy = false;
  List<String> _suggestions = ['设置模型'];
  String _label = '准备中';
  String _greeting = tr("嗨，我是 Pupu。稍等，我正在准备好和你聊天。");
  Future<void>? _initializing;

  @override
  String get initialReply => _greeting;
  @override
  String get label => tr(_backgroundBusy ? '执行任务中' : _label);
  @override
  bool get backgroundBusy => _backgroundBusy;
  @override
  bool get sensitiveInput => _sensitive;

  /// Staged for the next send only; cleared by the caller staging an empty list after a
  /// successful send, so a retry cannot silently re-send the same bytes.
  List<CompanionAttachmentDraft> _stagedAttachments = [];
  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) {
    _stagedAttachments = List.unmodifiable(drafts);
  }

  @override
  bool get imageInputSupported => _imageInputSupported;
  @override
  List<String> get suggestions => _suggestions;

  @override
  Future<void> initialize() => _initializing ??= _start();

  @override
  Future<Map<String, dynamic>> abilityControl({
    String action = 'list',
    String? id,
    bool? enabled,
    int? revision,
    bool confirmImpact = false,
  }) => _request('ability_control', {
    'action': action,
    'abilityId': id,
    'enabled': enabled,
    'revision': revision,
    'confirmImpact': confirmImpact,
  });

  @override
  Future<Map<String, dynamic>> liveStart({Map<String, dynamic>? model}) =>
      _request('live_start', {'model': model});

  @override
  Future<Map<String, dynamic>> liveStop() => _request('live_stop', {});

  @override
  Future<Map<String, dynamic>> liveAsk(String text, {String source = 'text'}) =>
      _request('live_ask', {'text': text, 'source': source});

  @override
  Future<void> liveInterrupt() async {
    await _request('live_interrupt', {});
  }

  @override
  Future<void> liveConfirm(String confirmId, bool approved) async {
    await _request('live_confirm', {
      'confirmId': confirmId,
      'approved': approved,
    });
  }

  @override
  Future<Map<String, dynamic>> liveSetCapabilities(
    Map<String, dynamic> capabilities,
  ) => _request('live_set_capabilities', {'capabilities': capabilities});

  @override
  Future<void> liveAudio(String data) async {
    await _request('live_audio', {'data': data});
  }

  /// UI preferences: display only, model behaviour unaffected.
  @override
  Future<Map<String, dynamic>> uiPrefs() => _request('get_ui_prefs', {});

  @override
  Future<void> setHelperProfile({
    required String profileId,
    String? key,
  }) async {
    await _request('set_helper_profile', {
      'profileId': profileId,
      'key': key ?? '',
    });
  }

  @override
  Future<Map<String, dynamic>?> createLiveModel({
    required String provider,
    required String model,
    required String key,
    String? baseUrl,
    String? api,
    String? realtimeProvider,
  }) async {
    final result = await _request('model_profiles', {
      'action': 'create_live',
      'provider': provider,
      'model': model,
      'key': key,
      if (baseUrl != null && baseUrl.isNotEmpty) 'baseUrl': baseUrl,
      if (api != null && api.isNotEmpty) 'api': api,
      if (realtimeProvider != null && realtimeProvider.isNotEmpty)
        'realtimeProvider': realtimeProvider,
    });
    if (result['ok'] != true) return result;
    final account = result['account'] as String?;
    if (account != null && account.isNotEmpty) {
      await _data.invokeMethod<void>('saveKey', {
        'key': key.trim(),
        'account': account,
      });
    }
    return result;
  }

  @override
  Future<Map<String, dynamic>> setUiPref(String key, Object value) =>
      _request('set_ui_pref', {'key': key, 'value': value});

  @override
  Future<Map<String, dynamic>> mcpControl({
    String action = 'list',
    String? id,
    String? title,
    Map<String, dynamic>? source,
    String? query,
    String? name,
  }) => _request('mcp_control', {
    'action': action,
    'id': ?id,
    'title': ?title,
    'source': ?source,
    'query': ?query,
    'name': ?name,
  });

  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) => _request('remote_control', {
    'action': action,
    'url': url,
    'deviceId': deviceId,
  });

  @override
  Future<Map<String, dynamic>> modelProfiles({
    String action = 'list',
    String? id,
  }) => _request('model_profiles', {'action': action, 'profileId': id});

  @override
  Future<Map<String, dynamic>?> forgetModelProfile(String id) =>
      _request('model_profiles', {'action': 'forget', 'profileId': id});

  @override
  Future<Map<String, dynamic>> discoverModels({
    required String provider,
    required String baseUrl,
    required String key,
    String? api,
  }) => _request('model_profiles', {
    'action': 'discover',
    'provider': provider,
    'baseUrl': baseUrl,
    'key': key,
    'api': api,
  });

  @override
  Future<Map<String, dynamic>?> createModelProfile({
    required String provider,
    required String model,
    required String key,
    String? baseUrl,
    String? api,
  }) async {
    final result = await _request('model_profiles', {
      'action': 'create',
      'provider': provider,
      'model': model,
      'key': key,
      if (baseUrl != null && baseUrl.isNotEmpty) 'baseUrl': baseUrl,
      if (api != null && api.isNotEmpty) 'api': api,
    });
    if (result['switched'] != true) return result;
    // Two slots like switch: active for the next launch, service for switching back;
    // writing only active loses the key.
    _apply(result);
    if (!host.scopedCredentials) {
      await _data.invokeMethod<void>('saveKey', {'key': key.trim()});
    }
    final account = result['keyAccount'] as String?;
    if (account != null && account.isNotEmpty) {
      await _data.invokeMethod<void>('saveKey', {
        'key': key.trim(),
        'account': account,
      });
    }
    return result;
  }

  @override
  Future<Map<String, dynamic>?> switchModel(String id, String key) async {
    final result = await _request('model_profiles', {
      'action': 'switch',
      'profileId': id,
      'key': key,
    });
    if (result['switched'] != true) return result;
    if (host.scopedCredentials) _apply(result);
    // The active slot is what the next launch reads before it knows any config, so a switch that
    // only updated the named slot would come back on the old key after a restart.
    if (!host.scopedCredentials) {
      await _data.invokeMethod<void>('saveKey', {'key': key.trim()});
    }
    return result;
  }

  @override
  Future<String?> keyFor(String account) async {
    try {
      return await _data.invokeMethod<String>('getKey', {'account': account});
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  Future<void> _start() async {
    _data.setMethodCallHandler((call) async {
      if (call.method == 'taskEnvironmentReady') {
        return _request('task_environment', {});
      }
      if (call.method == 'remoteApproval') {
        return _request('remote_approval', {
          'payload': Map<String, dynamic>.from(call.arguments as Map),
        });
      }
      throw MissingPluginException();
    });
    try {
      final paths = DesktopPaths.decode(
        await _data.invokeMapMethod<String, dynamic>('paths'),
      );
      String? key;
      try {
        if (!host.scopedCredentials) {
          key = await _data.invokeMethod<String>('getKey');
        }
      } on PlatformException {
        // The conversation can ask for the key again if Keychain is unavailable.
      }
      _process = await Process.start(
        paths.node,
        [
          '--no-warnings',
          paths.harness,
          paths.data,
          if (host == DesktopHost.windows) '--windows',
        ],
        workingDirectory: paths.data,
        environment: {
          'PI_CODING_AGENT_DIR': '${paths.data}/pi',
          'PUPU_LOCALE': PupuL10n.locale,
        },
      );
      if (_disposed) {
        _process!.kill();
        return;
      }
      final running = _process!;
      running.stdin.encoding = utf8;
      _watchdog = ConnectionWatchdog(() => _probeForLife(running))..touch();
      running.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              try {
                final event = jsonDecode(line) as Map<String, dynamic>;
                if (!identical(_process, running)) return;
                _healthProbe?.cancel();
                _watchdog?.touch();
                if (event['heartbeat'] == true) return;
                if (event.containsKey('codexActivity')) {
                  _codexBusy = event['codexActivity'] == true;
                  unawaited(
                    _holdActivity(_backgroundBusy || _codexBusy, _process),
                  );
                } else if (event.containsKey('activity')) {
                  _backgroundBusy = event['activity'] == true;
                  // Hold an App Nap suppressor for as long as the backend reports real
                  // work. This is the task lifecycle: ordinary turns, collaboration
                  // deliveries and scheduled runs all surface here, so one token per
                  // backend process covers every one of them without the UI having to
                  // refresh to keep the task moving.
                  unawaited(
                    _holdActivity(_backgroundBusy || _codexBusy, _process),
                  );
                  onActivity?.call();
                } else if (event['helper'] is List) {
                  // Helpers dispatched / returned: count and what they do only; the process
                  // stays out.
                  onHelper?.call([
                    for (final item in event['helper'] as List)
                      if (item is String && item.trim().isNotEmpty) item.trim(),
                  ]);
                } else if (event['plan'] is Map) {
                  // Plan pushed on every change; before it only showed after the turn ended.
                  final items = (event['plan'] as Map)['items'];
                  if (items is List) {
                    onPlan?.call(
                      CompanionPlan(null, [
                        for (final item in items)
                          if (item is Map)
                            CompanionPlanStep(
                              '${item['step'] ?? ''}',
                              '${item['status'] ?? 'pending'}',
                            ),
                      ]),
                    );
                  }
                } else if (event['attachmentResult'] is List) {
                  // Straight from the backend that built the request: which attachments were
                  // actually delivered, per item, with the reason for the ones that were not.
                  onAttachmentResult?.call([
                    for (final entry in event['attachmentResult'] as List)
                      if (entry is Map) Map<String, Object?>.from(entry),
                  ]);
                } else if (event['hostId'] != null) {
                  unawaited(_handleHost(event));
                } else if (event['run'] is Map) {
                  // The backend announces the foreground user run so guidance binds to
                  // exactly it: session id, request id and a fresh per-run epoch.
                  final run = Map<String, dynamic>.from(event['run'] as Map);
                  onRun?.call(
                    CompanionRun(
                      // The backend may send this as a number or a string; the binding
                      // must not depend on which.
                      requestId: run['requestId'].toString(),
                      sessionId: run['sessionId'] as String?,
                      epoch: (run['epoch'] as num?)?.toInt() ?? 0,
                      phase: (run['phase'] as String?) ?? 'start',
                    ),
                  );
                } else if (event['guidance'] is Map) {
                  final guidance = Map<String, dynamic>.from(
                    event['guidance'] as Map,
                  );
                  if (guidance['phase'] == 'adopted') {
                    _unadopted.remove(guidance['guidanceId']);
                    _adopted.add(guidance['guidanceId'] as String);
                  }
                  if (guidance['phase'] == 'interrupted') {
                    _unadopted.remove(guidance['guidanceId']);
                    _interrupted.add(guidance['guidanceId'] as String);
                  }
                  onGuidance?.call(
                    CompanionGuidance(
                      phase: guidance['phase'] as String,
                      guidanceId: guidance['guidanceId'] as String,
                      text: (guidance['text'] as String?) ?? '',
                      sessionId: guidance['sessionId'] as String?,
                      targetRunId: guidance['targetRunId'] as String?,
                    ),
                  );
                } else if (event['thinking'] is Map) {
                  // Triple-think round number, no content: drafts never show.
                  final step = Map<String, dynamic>.from(
                    event['thinking'] as Map,
                  );
                  onThinking?.call(
                    CompanionThinkRound(
                      round: (step['round'] as num?)?.toInt() ?? 1,
                      total: (step['total'] as num?)?.toInt() ?? 3,
                      phase: step['phase'] as String? ?? 'running',
                      seconds: (step['seconds'] as num?)?.toInt(),
                    ),
                  );
                } else if (event['react'] is Map) {
                  // The reaction is attached to the user message — a live event that drops
                  // an emoji-only bubble.
                  final react = CompanionReact.fromJson(
                    Map<String, dynamic>.from(event['react'] as Map),
                  );
                  if (react.emoji.isNotEmpty) onReact?.call(react);
                } else if (event['remoteTurn'] is Map ||
                    event['collaboration'] is Map) {
                  // Both arrive outside a local send; retain their origin so the UI
                  // distinguishes phone messages from collaboration notices.
                  final remoteUser = event['remoteTurn'] is Map;
                  final turn = Map<String, dynamic>.from(
                    event[remoteUser ? 'remoteTurn' : 'collaboration'] as Map,
                  );
                  onCollaboration?.call(
                    CompanionCollaboration(
                      id: turn['id'] as String,
                      sessionId: turn['sessionId'] as String,
                      phase: turn['phase'] as String,
                      text: turn['text'] as String?,
                      historyText: turn['historyText'] as String?,
                      completed: turn['completed'] == true,
                      remoteUser: remoteUser,
                    ),
                  );
                } else if (event['channel'] is Map) {
                  // A new channel conversation or a status change: the sidebar must re-read the list.
                  final read = event['channel']['remoteRead'];
                  if (read is String) onRemoteRead?.call(read);
                  if (event['channel']['status'] != null) {
                    onChannelStatus?.call();
                  } else {
                    onChannelSessions?.call();
                  }
                } else if (event['live'] is Map) {
                  onLive?.call(Map<String, dynamic>.from(event['live'] as Map));
                } else if (event['dream'] is Map) {
                  final id = event['dream']['sessionId'];
                  if (id is String && id.isNotEmpty) onDream?.call(id);
                } else if (event['sharedSpace'] is Map) {
                  onSharedSpace?.call();
                } else if (event['notice'] is Map) {
                  final notice = Map<String, dynamic>.from(
                    event['notice'] as Map,
                  );
                  onNotice?.call(
                    CompanionNotice(
                      id: notice['id'] as String,
                      title: notice['title'] as String,
                      text: notice['text'] as String,
                      kind: notice['kind'] as String,
                      completed: notice['completed'] == true,
                      sessionId: notice['sessionId'] as String?,
                      messageId: notice['messageId'] as String?,
                    ),
                  );
                } else if (event['assistantMessage'] is String) {
                  if (_pending.containsKey(event['id'])) {
                    onAssistantMessage?.call(
                      event['assistantMessage'] as String,
                    );
                  }
                } else if (event['delta'] is String) {
                  if (_pending.containsKey(event['id'])) {
                    onPartial?.call(event['delta'] as String);
                  }
                } else if (event['thinking'] is String) {
                  // Model reasoning on its own channel: not part of the answer, or nobody
                  // knows which sentence counts.
                  //
                  // Named onReasoning, not onThinking (that one is the triple-think round notice).
                  if (_pending.containsKey(event['id'])) {
                    onReasoning?.call(event['thinking'] as String);
                  }
                } else {
                  final request = _pending.remove(event['id']);
                  if (request == null) return;
                  if (event['error'] != null) {
                    // Keep the code the backend reported: callers distinguish "a turn is running"
                    // from "that key no longer works", and a fixed string made every one of those
                    // look identical — the ability switches were already matching on codes that
                    // never arrived.
                    request.completeError(harnessFailure(event['error']));
                  } else {
                    request.complete(
                      Map<String, dynamic>.from(event['result'] as Map),
                    );
                  }
                }
              } on FormatException {
                // Non-protocol diagnostics must never appear in the conversation.
              }
            },
            onError: (_) => _connectionLost(running),
            onDone: () => _connectionLost(running),
          );
      // Drain diagnostics without persisting request contents or credentials.
      _process!.stderr.listen((_) {});
      unawaited(running.exitCode.then((_) => _connectionLost(running)));
      if (host.scopedCredentials) {
        final profile = await _request('credential_account', {});
        final account = profile['account'] as String?;
        if (account != null) key = await keyFor(account);
      }
      final result = await _request('init', {
        'apiKey': key,
        'roots': paths.roots,
        'timeZone': paths.timeZone,
      });
      _apply(result);
      recoveredDraft = result['recoveredDraft'] as String?;
      if (host.scopedCredentials) {
        try {
          final state = await modelProfiles();
          final id = state['helperProfileId'];
          if (id is String && id.isNotEmpty) {
            for (final profile in state['profiles'] as List) {
              if (profile['id'] != id) continue;
              final key = await keyFor(profile['account'] as String);
              await setHelperProfile(profileId: id, key: key);
              break;
            }
          }
        } catch (_) {
          // A missing helper credential must not prevent the main chat from starting.
        }
      }
      // The backend owns the capability computation, so it travels with the init reply. Absent
      // or unclear means text-only: the UI must never claim to have seen an image it cannot
      // actually parse.
      _imageInputSupported = result['imageInputSupported'] == true;
      _greeting = result['text'] as String;
      if (Platform.environment['PUPU_UPDATE_PROBE'] == '1') {
        stdout.writeln('PUPU_READY:$pid');
        await stdout.flush();
      }
    } catch (_) {
      _process?.kill();
      _process = null;
      _label = '连接未就绪';
      _greeting = tr("我的连接模块暂时没启动起来。请重新打开 Pupu，我会再试一次。");
    }
  }

  Future<void> _handleHost(Map<String, dynamic> event) async {
    final running = _process;
    final args = event['args'] as Map?;
    final commandId = event['method'] == 'runCommand'
        ? (args?['commandId'] as String?)
        : null;
    if (commandId != null) _commandIds.add(commandId);
    final codexId = event['method'] == 'codexAuthorize'
        ? (args?['requestId'] as String?)
        : null;
    if (codexId != null) _codexIds.add(codexId);
    final desktopId =
        [
          'requestFolder',
          'desktopApplications',
          'desktopAuthorize',
          'desktopOpenApplication',
          'desktopSelectWindow',
          'desktopConfirmAction',
          'desktopConfirmTool',
          'desktopPermissionHelp',
        ].contains(event['method'])
        ? (args?['requestId'] as String?)
        : null;
    if (desktopId != null) _desktopIds.add(desktopId);
    final response = <String, dynamic>{'hostId': event['hostId']};
    try {
      if (host == DesktopHost.windows) {
        if (event['method'] != 'windowsAction') throw UnsupportedError('host');
        response['value'] = await onWindowsAction?.call(
          args!['operation'] as String,
          args['detail'] as Map?,
        );
      } else {
        if (![
          'codexAuthorize',
          'codexLocate',
          'codexPresentThread',
          'fileOp',
          'remoteGrantFolder',
          'remoteSpaceSnapshot',
          'remoteSpaceStorage',
          'requestFolder',
          'operationTrust',
          'commandTrust',
          'runCommand',
          'cancelCommand',
          'desktopApplications',
          'desktopAuthorize',
          'desktopOpenApplication',
          'desktopSelectWindow',
          'desktopConfirmAction',
          'desktopConfirmTool',
          'desktopCancel',
          'desktopValidateTarget',
          'desktopValidateTool',
          'desktopReleaseTarget',
          'desktopPermissionHelp',
        ].contains(event['method'])) {
          throw StateError('unsupported host operation');
        }
        response['value'] = await _data.invokeMethod<Object?>(
          event['method'] as String,
          event['args'],
        );
      }
    } on PlatformException catch (error) {
      response['error'] = error.message ?? tr("文件操作失败。");
      response['errorCode'] = error.code;
    } catch (_) {
      response['error'] = tr("文件操作失败。");
    }
    if (commandId != null) _commandIds.remove(commandId);
    if (codexId != null) _codexIds.remove(codexId);
    if (desktopId != null) _desktopIds.remove(desktopId);
    if (!_disposed && identical(running, _process)) {
      try {
        running?.stdin.writeln(jsonEncode(response));
      } catch (_) {
        /* Process exited. */
      }
    }
  }

  /// Holds or releases the native App Nap suppression for a backend process. The id is
  /// derived from that process instance, and the release passes the same instance, so a
  /// late release from a replaced backend can never release the new one's activity. A
  /// failure to reach the host is never fatal to the run.
  Future<void> _holdActivity(bool active, Process? process) async {
    final pid = process?.pid;
    if (pid == null || !host.nativeDesktop) return;
    try {
      await _data.invokeMethod<Object?>('runActivity', {
        'id': 'backend-$pid',
        'active': active,
      });
    } catch (_) {
      /* A missing or older host simply does not suppress App Nap. */
    }
  }

  /// Ask the live process whether it is still there, then allow a short grace before
  /// treating the silence as a lost connection. Shared by the watchdog and by the wake
  /// path, so a wake probes the same running process instead of waiting out another whole
  /// silence window. Nothing is restarted or replayed here.
  void _probeForLife(Process running) {
    if (!identical(_process, running)) {
      return; // a newer process owns the transport now
    }
    try {
      _healthProbe?.cancel();
      running.stdin.writeln(jsonEncode({'method': 'ping'}));
      _healthProbe = Timer(const Duration(seconds: 10), () {
        // A queued callback still runs after a pause, and a timer cannot be recalled, so the
        // state is checked here as well: a machine sleep must not become a lost connection.
        if (_sleeping || _disposed) return;
        _connectionLost(running);
      });
    } catch (_) {
      _connectionLost(running);
    }
  }

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async {
    // The native panel does the reading (and refuses oversized or special files); anything
    // it hands back is kept exactly as it came, so nothing is silently converted here.
    if (host == DesktopHost.windows) {
      return droppedAttachments(await WindowsShell.pickAttachments());
    }
    return _draftsFromNative('chooseAttachments');
  }

  @override
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async {
    // ⌘V on the composer: the pasteboard is read natively, because a file copied in Finder is not
    // plain text and Flutter's own clipboard can only offer text. Plain text pastes as usual — this
    // path deliberately never returns it, so ordinary copying is untouched.
    if (host == DesktopHost.windows) {
      final data = await WindowsShell.pasteAttachments();
      if (data is Uint8List) return _windowsDrafts([data]);
      return droppedAttachments((data as List?)?.cast<String>() ?? []);
    }
    return _draftsFromNative('clipboardAttachments');
  }

  @override
  Future<List<CompanionAttachmentDraft>> droppedAttachments(
    List<String> paths,
  ) => _windowsDrafts(paths);

  Future<List<CompanionAttachmentDraft>> _windowsDrafts(
    List<Object> sources,
  ) async {
    if (host != DesktopHost.windows || sensitiveInput || sources.isEmpty) {
      return [];
    }
    final raw = <Map<String, dynamic>>[];
    const mb = 1024 * 1024;
    int total = 0;
    final limit = tr('一次最多 5 个文件，单个 10 MB，合计 20 MB。');
    if (sources.length > 5) throw FormatException(limit);
    for (final source in sources) {
      final name = source is String
          ? source.split(RegExp(r'[/\\]')).last
          : 'Clipboard.png';
      try {
        late Uint8List bytes;
        if (source is String) {
          if (!RegExp(r'^[A-Za-z]:[\\/]').hasMatch(source) ||
              await FileSystemEntity.type(source, followLinks: false) !=
                  FileSystemEntityType.file) {
            throw const FormatException();
          }
          final f = await File(source).open();
          try {
            final n = await f.length();
            if (n > 10 * mb || n + total > 20 * mb) {
              throw FormatException(limit);
            }
            bytes = await f.read(n);
            if (bytes.length != n) throw const FormatException();
          } finally {
            await f.close();
          }
        } else {
          bytes = source as Uint8List;
        }
        if (bytes.length > 10 * mb || total + bytes.length > 20 * mb) {
          throw FormatException(limit);
        }
        total += bytes.length;
        final data = base64Encode(bytes);
        final info = await _request('document_text', {
          'name': name,
          'bytesBase64': data,
        });
        if (info['mime'] == 'text/plain' && bytes.length > 256 * 1024) {
          throw FormatException(tr('文本文件不能超过 256 KB'));
        }
        raw.add({...info, 'name': name, 'bytesBase64': data});
      } catch (e) {
        raw.add({
          'name': name,
          'reason': e is FormatException && e.message.isNotEmpty
              ? e.message
              : tr('读取失败或内容大小异常'),
        });
      }
    }
    return _decodeDrafts(raw, prepared: true);
  }

  Future<List<CompanionAttachmentDraft>> _draftsFromNative(
    String method,
  ) async {
    final raw = await _data.invokeListMethod<Object?>(method) ?? [];
    return _decodeDrafts(raw);
  }

  Future<List<CompanionAttachmentDraft>> _decodeDrafts(
    List<Object?> raw, {
    bool prepared = false,
  }) async {
    final drafts = <CompanionAttachmentDraft>[];
    for (final item in raw) {
      if (item is! Map) continue;
      final name = item['name'];
      if (name is! String) continue;
      // The native side reports what it refused and why; those become visible failed chips rather
      // than disappearing. A file that is silently dropped is the behaviour this replaced.
      final reason = item['reason'];
      if (reason is String) {
        drafts.add(
          CompanionAttachmentDraft(name: name, mime: '', bytesBase64: '')
            ..status = 'failed'
            ..reason = reason,
        );
        continue;
      }
      final mime = item['mime'];
      final bytes = item['bytesBase64'];
      if (mime is! String || bytes is! String) continue;
      // Prepare before staging so queued turns and live guidance use the same text.
      Map<String, dynamic> extracted = prepared
          ? Map<String, dynamic>.from(item)
          : const {};
      if (!prepared &&
          RegExp(r'\.(pdf|docx|xlsx)$', caseSensitive: false).hasMatch(name)) {
        await initialize();
        extracted = await _request('document_text', {
          'name': name,
          'mime': mime,
          'bytesBase64': bytes,
        });
      }
      drafts.add(
        CompanionAttachmentDraft(
          name: name,
          mime: mime,
          bytesBase64: bytes,
          pdfText: extracted['pdfText'] as String?,
          pdfTextError: extracted['pdfTextError'] as String?,
          docxText: extracted['docxText'] as String?,
          docxTextError: extracted['docxTextError'] as String?,
          xlsxText: extracted['xlsxText'] as String?,
          xlsxTextError: extracted['xlsxTextError'] as String?,
        ),
      );
    }
    return drafts;
  }

  @override
  Future<Map<String, Object?>> clearAttachments(String sessionId) async {
    // Errors surface unchanged so the caller can tell the three real cases apart: SESSION_BUSY
    // (a turn is running), TASK_SESSION_READ_ONLY (a scheduled task's session) and
    // SESSION_NOT_FOUND. Hidden sessions are clearable too — only deleting one is refused — and
    // the reply reports cleared/reclaimedBytes/partial so the UI never has to assume.
    return await _request('clear_attachments', {'sessionId': sessionId});
  }

  @override
  Future<void> acknowledgeNotice(String id) async {
    try {
      await _request('ack_notice', {'noticeId': id});
    } catch (_) {
      /* Replayed after restart. */
    }
  }

  @override
  Future<void> setLifecycle(String phase, {int? generation}) async {
    // Only the two phases the native side may send; anything else is ignored rather than
    // guessed at. Lock screen is not sleep and never reaches here.
    if (phase != 'sleep' && phase != 'wake') return;
    if (phase == 'sleep') {
      // Two stages, not one: the watchdog and the health probe both have to stop, or the
      // watchdog's own timer can still fire a fresh ping (and the 10s kill) after the
      // sleep. Lock screen is not wired here at all — it is not a sleep.
      _watchdog?.pause();
      _healthProbe?.cancel();
      _sleeping = true;
    } else {
      // Wake: bring the watchdog back on a fresh silence budget, then ask the same live
      // process whether it is still there instead of waiting out another silence window.
      _watchdog?.resumeAfterWake();
      _sleeping = false;
      final running = _process;
      if (running != null) _probeForLife(running);
    }
    try {
      await _request('lifecycle', {
        'phase': phase,
        // Forwarded so the backend can drop a stale or repeated event on its own side too,
        // rather than trusting the UI's ordering.
        'generation': ?generation,
      });
    } catch (_) {
      // A failed control call must not take the live turn down, and it never replays
      // anything. The backend reports partial coverage on its own.
    }
  }

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async {
    // Its own request id and result: the running send keeps its own ACK untouched.
    try {
      final data = await _request('steer', {
        'guidanceId': guidanceId,
        'text': text,
        'sessionId': sessionId,
        'targetRunId': targetRunId,
        'runEpoch': runEpoch,
        // Pictures staged next to the guidance go with it; before this they stayed behind
        // in the composer while the text was already inside the running turn.
        if (attachments.isNotEmpty)
          'attachments': [for (final draft in attachments) draft.toJson()],
      });
      if (data['accepted'] == true &&
          !_adopted.contains(guidanceId) &&
          !_interrupted.contains(guidanceId)) {
        // Remember it until adoption is observed, so a transport loss can hand it back.
        // Skipped when adoption already arrived: order must not decide this.
        _unadopted[guidanceId] = CompanionGuidance(
          phase: 'queued',
          guidanceId: guidanceId,
          text: text,
          sessionId: sessionId,
          targetRunId: targetRunId,
        );
      }
      return CompanionSteerResult(
        accepted: data['accepted'] == true,
        reason: data['reason'] as String?,
        duplicate: data['duplicate'] == true,
      );
    } catch (_) {
      // A refused or failed steer is reported, never silently turned into a send.
      return const CompanionSteerResult(
        accepted: false,
        reason: 'REQUEST_FAILED',
        duplicate: false,
      );
    }
  }

  void _apply(Map<String, dynamic> result) {
    _sensitive = result['sensitive'] == true;
    _stage = result['stage'] as String?;
    _suggestions = (result['suggestions'] as List?)?.cast<String>() ?? ['设置模型'];
    _label =
        result['labelKey'] as String? ?? result['label'] as String? ?? '陪着你';
  }

  Future<Map<String, dynamic>> _request(
    String method,
    Map<String, Object?> args,
  ) async {
    if (_disposed || _process == null) throw StateError('harness unavailable');
    final id = ++_sequence;
    if (method == 'send') _activeSend = id;
    final result = Completer<Map<String, dynamic>>();
    _pending[id] = result;
    _process!.stdin.writeln(
      jsonEncode(harnessEnvelope(id, method, PupuL10n.locale, args)),
    );
    try {
      // A live agent may legitimately take many minutes; heartbeat and process
      // exit detect transport loss while the engine owns model/tool deadlines.
      return await (method == 'send' || method == 'remote_approval'
          ? result.future
          : result.future.timeout(const Duration(seconds: 100)));
    } finally {
      _pending.remove(id);
      if (_activeSend == id) _activeSend = null;
    }
  }

  void _failRequests() {
    for (final request in _pending.values) {
      if (!request.isCompleted) {
        request.completeError(StateError('harness stopped'));
      }
    }
    _pending.clear();
  }

  @override
  Future<List<String>> listFolders() async =>
      await _data.invokeListMethod<String>('listFolders') ?? [];

  Future<void> _syncFolders(List<String> roots) async {
    final result = await _request('set_roots', {'roots': roots});
    _apply(result);
  }

  @override
  Future<List<String>?> addFolders() async {
    await initialize();
    final roots = await _data.invokeListMethod<String>('chooseFolder');
    if (roots != null) await _syncFolders(roots);
    return roots;
  }

  @override
  Future<List<String>> removeFolder(String path) async {
    await initialize();
    final roots =
        await _data.invokeListMethod<String>('removeFolder', path) ?? [];
    await _syncFolders(roots);
    return roots;
  }

  /// Space context reported by the page: sent with the next message, cleared after.
  Map<String, dynamic>? _spaceContext;

  @override
  void setSpaceContext(Map<String, dynamic>? context) {
    _spaceContext = context;
  }

  @override
  Future<CompanionReply> respond(String message) async {
    // A replacement process may have lost the key prompt. Never replay a secret
    // as a normal message, even when the previous profile still works.
    final wasSecret = _sensitive;
    _cancelled = false;
    await initialize();
    if (_cancelled) {
      return CompanionReply(tr("好，先停在这里。"), PupuMood.listen);
    }
    if (wasSecret && !_sensitive) {
      return CompanionReply(initialReply, PupuMood.listen);
    }
    try {
      if (host.nativeDesktop && !_sensitive && message.trim() == '取消文件授权') {
        await _data.invokeMethod<void>('clearFolders');
        await _request('set_roots', {'roots': <String>[]});
        return CompanionReply(tr("文件夹授权已取消，之后需要重新选择文件夹才能访问。"), PupuMood.listen);
      }
      if (host.nativeDesktop &&
          !_sensitive &&
          RegExp(r'^(?:授权|选择|允许访问)文件夹[。！!]*$').hasMatch(message.trim())) {
        final roots = await _data.invokeListMethod<String>('chooseFolder');
        if (roots == null) {
          return CompanionReply(tr("好，暂时不授权文件夹。"), PupuMood.listen);
        }
        final result = await _request('set_roots', {'roots': roots});
        _apply(result);
        return CompanionReply(
          '${result['text']}\n${roots.join('、')}',
          PupuMood.happy,
        );
      }
      final result = await _request('send', {
        'message': message,
        // Plan mode applies to this one message only: cleared after reading.
        if (planMode) 'plan': true,
        // Same for triple-think: this sentence runs three passes, the next is back to normal.
        if (tripleThink) 'think': 3,
        // Attachments ride the same request as the text so the two cannot drift apart. They go
        // as they came; whether they can be used is the backend's decision, taken against the
        // runtime's declared modality rather than inferred here.
        if (_stagedAttachments.isNotEmpty)
          'attachments': [
            for (final draft in _stagedAttachments) draft.toJson(),
          ],
        // Space page's self-reported state: this turn only, dropped after use like
        // plan and triple-think.
        if (_spaceContext != null) 'spaceContext': _spaceContext,
      });
      _spaceContext = null;
      planMode = false;
      tripleThink = false;
      _apply(result);
      if (result['acceptedKey'] == true) {
        try {
          final key = message.trim();
          // Two slots, deliberately: the active one is what the next launch reads before it knows
          // any config, and the named one is what a later switch back to this service reads.
          // Writing only the active slot is what made the previous service unreachable.
          if (!host.scopedCredentials) {
            await _data.invokeMethod<void>('saveKey', {'key': key});
          }
          final account = result['keyAccount'] as String?;
          if (account != null && account.isNotEmpty) {
            await _data.invokeMethod<void>('saveKey', {
              'key': key,
              'account': account,
            });
          }
        } on PlatformException {
          return CompanionReply(
            host.scopedCredentials
                ? tr("已连接，但密钥保存失败。下次启动需要重新输入。")
                : tr("已经连上啦，不过密钥没能保存到钥匙串。本次可以使用，下次打开需要重新提供。"),
            PupuMood.listen,
          );
        }
      }
      return CompanionReply(
        _cancelled ? tr("好，先停在这里。") : result['text'] as String,
        PupuMood.values.byName(result['mood'] as String? ?? 'idle'),
        completed: !_cancelled && result['taskCompleted'] == true,
      );
    } catch (_) {
      if (_cancelled && _process != null) {
        return CompanionReply(tr("好，先停在这里。"), PupuMood.listen);
      }
      return CompanionReply(
        _process == null
            ? tr("执行连接已断开，已完成的操作不会回滚。请先核对任务进度，再继续；下次发送时我会重新连接。")
            : tr("这次请求未完成，请先核对已执行的步骤，避免重复操作。"),
        PupuMood.listen,
        completed: false,
      );
    }
  }

  @override
  Future<Map<String, dynamic>> channelState() async {
    await initialize();
    return _request('channel_state', {});
  }

  @override
  Future<Map<String, dynamic>> weixin(
    String action, {
    String? ticket,
    String? verification,
  }) async {
    await initialize();
    return _request('channel_weixin', {
      'action': action,
      'ticket': ?ticket,
      'verification': ?verification,
    });
  }

  @override
  Future<void> channelConnect({
    required String botId,
    required String secret,
  }) async {
    await initialize();
    await _request('channel_connect', {'botId': botId, 'secret': secret});
  }

  @override
  Future<void> channelDisconnect({bool forget = false}) async {
    await initialize();
    await _request('channel_disconnect', {'forget': forget});
  }

  @override
  Future<CompanionHistory> listSessions() async {
    await initialize();
    final result = await _request('list_sessions', {});
    return CompanionHistory(
      (result['items'] as List)
          .map(
            (item) => CompanionSession.fromJson(
              Map<String, dynamic>.from(item as Map),
            ),
          )
          .toList(),
      result['activeId'] as String?,
      busy: result['busy'] == true,
      plan: result['plan'] is Map
          ? CompanionPlan.fromJson(
              Map<String, dynamic>.from(result['plan'] as Map),
            )
          : null,
    );
  }

  @override
  Future<List<CompanionSpace>> listSpaces() async {
    await initialize();
    final result = await _request('list_spaces', {});
    return (result['items'] as List? ?? [])
        .map(
          (item) =>
              CompanionSpace.fromJson(Map<String, dynamic>.from(item as Map)),
        )
        .toList();
  }

  @override
  Future<CompanionSharedSpaceStatus> sharedSpaceStatus() async {
    await initialize();
    final result = await _request('shared_space_status', {});
    return CompanionSharedSpaceStatus(
      attention: (result['total'] as num?)?.toInt() ?? 0,
      boards: (result['boards'] as num?)?.toInt() ?? 0,
    );
  }

  @override
  Future<Map<String, dynamic>> addSpace({
    required String path,
    String? title,
  }) async {
    await initialize();
    return _request('add_space', {'path': path, 'title': ?title});
  }

  @override
  Future<String> localSpaceUrl(String id) async =>
      (await _request('windows_space', {'spaceId': id}))['url'] as String;

  @override
  Future<bool> renameSpace(String id, String title) async {
    await initialize();
    final result = await _request('rename_space', {
      'spaceId': id,
      'title': title,
    });
    return result['ok'] == true;
  }

  @override
  Future<bool> removeSpace(String id) async {
    await initialize();
    final result = await _request('remove_space', {'spaceId': id});
    return result['ok'] == true;
  }

  @override
  Future<Map<String, dynamic>> spaceResource(
    String id,
    String url,
    String domain,
    bool imageOnly,
    bool embed,
  ) => _request('space_resource', {
    'spaceId': id,
    'url': url,
    'domain': domain,
    'imageOnly': imageOnly,
    'embed': embed,
  });

  @override
  Future<bool> setSpacePinned(String id, bool pinned) async {
    await initialize();
    final result = await _request('pin_space', {
      'spaceId': id,
      'pinned': pinned,
    });
    return result['ok'] == true;
  }

  @override
  Future<bool> setSpaceIcon(String id, String icon) async {
    await initialize();
    final result = await _request('icon_space', {'spaceId': id, 'icon': icon});
    return result['ok'] == true;
  }

  @override
  Future<void> touchSpace(String id) async {
    await initialize();
    await _request('touch_space', {'spaceId': id});
  }

  @override
  Future<int> unreadTotal() async {
    await initialize();
    final result = await _request('unread_total', {});
    return (result['unread'] as num?)?.toInt() ?? 0;
  }

  @override
  Future<void> markSessionRead(String id) async {
    await initialize();
    await _request('mark_session_read', {'sessionId': id});
  }

  @override
  Future<List<Map<String, dynamic>>> listMemories({String query = ''}) async {
    await initialize();
    final data = await _request('list_memories', {'query': query});
    return (data['items'] as List? ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
  }

  @override
  Future<Map<String, dynamic>> memorySource(String id) async =>
      _request('memory_source', {'memoryId': id});

  @override
  Future<void> editMemory(
    String id,
    int revision,
    String action, {
    String? text,
    String? scope,
    bool? pinned,
  }) async {
    await _request('edit_memory', {
      'memoryId': id,
      'revision': revision,
      'action': action,
      'text': text,
      'scope': scope,
      'pinned': pinned,
    });
  }

  @override
  Future<void> taskAction(
    String action, {
    String? taskId,
    Map<String, dynamic>? decision,
  }) async {
    final result = await _request('task_approval', {
      'action': action,
      'taskId': taskId,
      'decision': decision,
    });
    if (action == 'manual' || action == 'resend') {
      if (result['ok'] != true) throw StateError('TASK_CHANGED');
      if (result['delivered'] == false) throw StateError('DELIVERY_FAILED');
    }
  }

  @override
  Future<List<Map<String, dynamic>>> windowsJobs({String? stop}) async {
    await initialize();
    final result = await _request('windows_jobs', {'stop': ?stop});
    return (result['items'] as List? ?? const [])
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async {
    await initialize();
    final result = await _request('list_tasks', {
      'offset': offset,
      'limit': limit,
    });
    return CompanionTaskPage.fromJson(result);
  }

  @override
  Future<List<CompanionDeliveryOption>> deliveryOptions() async {
    await initialize();
    final result = await _request('delivery_options', const {});
    final items = result['options'] as List? ?? const [];
    return items
        .whereType<Map>()
        .map(
          (item) =>
              CompanionDeliveryOption.fromJson(Map<String, dynamic>.from(item)),
        )
        .toList();
  }

  @override
  Future<bool> setTaskChannel(
    String taskId,
    String channelId, {
    String chatKey = '',
  }) async {
    await initialize();
    try {
      await _request('set_task_channel', {
        'taskId': taskId,
        'channelId': channelId,
        'chatKey': chatKey,
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    final result = await _request('open_session', {
      'sessionId': id,
      'activate': activate,
    });
    return _parseMessages(result['messages'] as List);
  }

  @override
  Future<String?> sessionRevision(String id) async {
    final result = await _request('session_revision', {'sessionId': id});
    return result['revision']?.toString();
  }

  @override
  Future<CompanionHistoryPage> openEarlierWindow(String id, int before) =>
      openSessionWindow(id, limit: 100, before: before);

  @override
  Future<CompanionHistoryPage> openSearchHit(
    String id,
    String messageId,
  ) async {
    final result = await _request('open_session', {
      'sessionId': id,
      'activate': true,
      'limit': 100,
      'focus': messageId,
    });
    return CompanionHistoryPage(
      messages: _parseMessages(result['messages'] as List),
      total: result['total'] as int,
      windowEnd: result['windowEnd'] as int?,
    );
  }

  @override
  Future<CompanionHistoryPage> openSessionWindow(
    String id, {
    bool activate = false,
    int limit = 300,
    int offset = 0,
    int? before,
  }) async {
    final result = await _request('open_session', {
      'sessionId': id,
      'activate': activate,
      'limit': limit,
      'offset': offset,
      'before': ?before,
    });
    final messages = _parseMessages(result['messages'] as List);
    // Old backends lack total: treat as everything, don't pretend earlier pages exist.
    final total = result['total'] is int
        ? result['total'] as int
        : offset + messages.length;
    return CompanionHistoryPage(
      revision: result['revision']?.toString(),
      messages: messages,
      total: total,
      // The plan travels with history: session state, not global.
      plan: result['plan'] is Map
          ? CompanionPlan.fromJson(
              Map<String, dynamic>.from(result['plan'] as Map),
            )
          : null,
    );
  }

  List<CompanionMessage> _parseMessages(List raw) => raw
      .map(
        (item) => CompanionMessage(
          item['role'] as String,
          item['text'] as String,
          id: item['id'] as String?,
          at: DateTime.tryParse('${item['createdAt'] ?? ''}')?.toLocal(),
          images: (item['images'] as List? ?? [])
              .whereType<Map>()
              .map(
                (raw) =>
                    CompanionImageRef.fromJson(Map<String, dynamic>.from(raw)),
              )
              .toList(),
          choice: item['choice'] == null
              ? null
              : CompanionChoice.fromJson(
                  Map<String, dynamic>.from(item['choice'] as Map),
                ),
          react: item['react'] == null
              ? null
              : CompanionReact.fromJson(
                  Map<String, dynamic>.from(item['react'] as Map),
                ),
          mode: item['mode'] as String?,
          reasoning: item['reasoning'] as String?,
          scheduled: item['scheduled'] is Map,
        ),
      )
      .toList();

  @override
  Future<CompanionImageData?> messageImage(
    String sessionId,
    String messageId, {
    int index = 0,
  }) async {
    try {
      final result = await _request('message_image', {
        'sessionId': sessionId,
        'messageId': messageId,
        'index': index,
      });
      final data = result['data'] as String? ?? '';
      if (data.isEmpty) return null;
      return CompanionImageData(
        base64Decode(data),
        result['mimeType'] as String? ?? 'image/png',
      );
    } catch (_) {
      // Missing counts as absent; the UI says it cannot open rather than drawing an empty box.
      return null;
    }
  }

  @override
  Future<CompanionSession?> newSession() async {
    final result = await _request('new_session', {});
    return CompanionSession.fromJson(result);
  }

  @override
  Future<CompanionHistory?> deleteSession(String id) async {
    final result = await _request('delete_session', {'sessionId': id});
    // delete_session returns the list after deletion; overwrite the sidebar rather than
    // removing a row locally.
    final items = result['items'];
    if (items is! List) return null;
    return CompanionHistory([
      for (final item in items)
        CompanionSession.fromJson(Map<String, dynamic>.from(item as Map)),
    ], result['activeId'] as String?);
  }

  @override
  Future<void> restoreSession(String id) async {
    await _request('restore_session', {'sessionId': id});
  }

  @override
  Future<void> renameSession(String id, String title) async {
    await _request('rename_session', {'sessionId': id, 'title': title});
  }

  @override
  Future<void> setProject(
    String id, {
    String root = '',
    String brief = '',
    String icon = '',
  }) async {
    await _request('set_project', {
      'sessionId': id,
      'root': root,
      'brief': brief,
      'icon': icon,
    });
  }

  @override
  Future<void> clearProject(String id) async {
    await _request('clear_project', {'sessionId': id});
  }

  @override
  Future<void> setPinned(String id, bool pinned) async {
    await _request('set_pinned', {'sessionId': id, 'pinned': pinned});
  }

  @override
  Future<CompanionSearchResult> searchSessions(String query) async {
    // Body only: titles are already in the list for instant display.
    final result = await _request('search_sessions', {
      'query': query,
      'scope': 'body',
    });
    return CompanionSearchResult.fromJson(result);
  }

  @override
  Future<String?> pickBackupFolder() =>
      host == DesktopHost.windows ? WindowsShell.pickSpace() : pickFolder();

  @override
  Future<Map<String, dynamic>> portableBackup(
    String folder,
    String vault,
    bool restore, {
    List<String> include = const [],
  }) async {
    await initialize();
    return _request('portable_backup', {
      'folder': folder,
      'vault': vault,
      'include': include,
      'restore': restore,
    });
  }

  @override
  Future<String?> pickFolder() async {
    await initialize();
    final roots = await _data.invokeListMethod<String>('chooseFolder');
    if (roots == null || roots.isEmpty) return null;
    return roots.first;
  }

  @override
  Future<void> leaveDetail() async {
    if (_stage == null) return;
    try {
      _apply(await _request('send', {'message': '取消设置'}));
    } catch (_) {
      // Retain the sensitive state if the harness cannot acknowledge cancellation.
    }
  }

  @override
  Future<void> cancel() async {
    _cancelled = true;
    _cancelDesktopPrompts();
    final running = _process;
    if (running == null) return;
    try {
      running.stdin.writeln(
        jsonEncode({'method': 'abort', 'requestId': _activeSend}),
      );
      // A stalled event loop cannot read abort. Probe now rather than after 45s of silence.
      if (!_sleeping && !(_healthProbe?.isActive ?? false)) {
        _probeForLife(running);
      }
    } catch (_) {
      _connectionLost(running);
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _cancelDesktopPrompts(includeCodex: true);
    _watchdog?.dispose();
    _healthProbe?.cancel();
    onAssistantMessage = null;
    onWindowsAction = null;
    onPartial = null;
    onNotice = null;
    onDream = null;
    onSharedSpace = null;
    onLive = null;
    onRemoteRead = null;
    onChannelSessions = null;
    onChannelStatus = null;
    onActivity = null;
    onThinking = null;
    _process?.kill();
    _failRequests();
  }
}
