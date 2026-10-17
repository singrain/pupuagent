import 'dart:async';

/// Monitors transport activity, never the total duration of an agent task.
///
/// A wall-clock timer also fires when the machine slept or the app was napped: the
/// process was suspended, no heartbeat could arrive, and on wake the timer is overdue
/// even though the transport was never silent while running. Without this check the
/// watchdog would kill a healthy backend (and the turn with it) right after every
/// screen lock. So a fire is only a real loss when the monotonic clock agrees that the
/// configured silence has actually elapsed.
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
  int _consecutiveSuspends = 0;

  /// True when a fire was treated as a suspend rather than a lost connection. Exposed for
  /// tests and diagnostics; it never changes what [onLost] means.
  int suspendSwallowed = 0;

  void touch() {
    if (_disposed) return;
    _lastTouch = _monotonic();
    _consecutiveSuspends = 0;   // real activity clears the fallback budget
    _timer?.cancel();
    _timer = Timer(silence, _fire);
  }

  /// Called once the native side confirms a sleep/wake cycle, so the next gap is judged
  /// against a fresh budget instead of the previous cycle's.
  void resumeAfterWake() {
    _consecutiveSuspends = 0;
    touch();
  }

  void _fire() {
    if (_disposed) return;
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
