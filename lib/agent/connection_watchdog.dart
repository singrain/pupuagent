import 'dart:async';

/// Monitors transport activity, never the total duration of an agent task.
///
/// Scope, stated honestly after review:
/// - This is ONE layer. The transport already pings after a silence and then grants a
///   short health probe, so a single overdue timer does not by itself mean the backend is
///   gone.
/// - A wall-clock timer can fire late or early because the process was suspended, and
///   whether the clock advances during sleep differs per platform and must be measured on
///   the target machine. It is not proof that the machine slept.
/// - The primary basis for suspend handling is therefore the native lifecycle
///   notification (willSleep/didWake), which calls [resumeAfterWake]; the monotonic gap
///   check here is only a bounded fallback and may not hide a real disconnection —
///   [maxConsecutiveSuspends] bounds how many fires in a row may be dismissed, and after
///   that a fire is always treated as a real loss.
/// - Bounding the number of dismissed fires does NOT prove that real sleep recovery is
///   correct; that needs the native events, the other timers in the run, and real-machine
///   measurement. Do not read this class as "sleep interruptions are fixed".
class ConnectionWatchdog {
  ConnectionWatchdog(
    this.onLost, {
    this.silence = const Duration(seconds: 45),
    this.maxConsecutiveSuspends = 2,
    Duration Function()? monotonic,
  }) : _monotonic = monotonic ?? _defaultClock;

  static final Stopwatch _defaultStopwatch = Stopwatch()..start();
  static Duration _defaultClock() => _defaultStopwatch.elapsed;

  final void Function() onLost;
  final Duration silence;

  /// How many times in a row a fire may be dismissed as a suspend. The gap check is only
  /// a fallback: lifecycle notifications are the primary signal, so it may never hide a
  /// real disconnection indefinitely. Lifecycle handling on the native side resets this.
  final int maxConsecutiveSuspends;
  final Duration Function() _monotonic;

  Timer? _timer;
  Duration _lastTouch = Duration.zero;
  bool _disposed = false;
  bool _paused = false;
  int _consecutiveSuspends = 0;

  /// True when a fire was treated as a suspend rather than a lost connection. Exposed for
  /// tests and diagnostics; it never changes what [onLost] means.
  int suspendSwallowed = 0;

  void touch() {
    if (_disposed) return;
    _lastTouch = _monotonic();
    _consecutiveSuspends = 0;   // real activity clears the fallback budget
    _timer?.cancel();
    // While paused for a sleep nothing is armed: re-arming would let a wall-clock timer
    // fire during the suspend, which is the whole failure this class guards against.
    _timer = _paused ? null : Timer(silence, _fire);
  }

  /// Suspends monitoring for a machine sleep: the timer is dropped rather than restarted,
  /// so the silence budget is not spent while the process is frozen. Different from
  /// [dispose] — a sleep is temporary and [resumeAfterWake] brings it back.
  void pause() {
    if (_disposed || _paused) return;
    _paused = true;
    _timer?.cancel();
    _timer = null;
  }

  /// Called once the native side confirms a sleep/wake cycle: resume monitoring and
  /// restart the silence budget from now, so the suspended stretch never counts.
  void resumeAfterWake() {
    if (_disposed) return;
    _paused = false;
    _consecutiveSuspends = 0;
    touch();
  }

  void _fire() {
    // A callback that was already queued still runs after a pause, and clearTimeout cannot
    // recall it, so the state is checked here as well — cancelling the timer is not enough
    // on its own.
    if (_disposed || _paused) return;
    final quiet = _monotonic() - _lastTouch;
    // Timers may fire a hair early, so only a clearly shorter elapsed time means the
    // process was suspended; anything close to the configured silence is a real loss.
    if (quiet * 10 < silence * 9 && _consecutiveSuspends < maxConsecutiveSuspends) {
      _consecutiveSuspends += 1;
      suspendSwallowed += 1;
      _timer = Timer(silence - quiet, _fire);
      return;
    }
    _consecutiveSuspends = 0;
    onLost();
  }

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
  }
}
