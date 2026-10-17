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
    Duration Function()? monotonic,
  }) : _monotonic = monotonic ?? _defaultClock;

  static final Stopwatch _defaultStopwatch = Stopwatch()..start();
  static Duration _defaultClock() => _defaultStopwatch.elapsed;

  final void Function() onLost;
  final Duration silence;
  final Duration Function() _monotonic;

  Timer? _timer;
  Duration _lastTouch = Duration.zero;
  bool _disposed = false;

  /// True when the last fire was treated as a suspend rather than a lost connection.
  /// Exposed for tests and diagnostics; it never changes what [onLost] means.
  int suspendSwallowed = 0;

  void touch() {
    if (_disposed) return;
    _lastTouch = _monotonic();
    _timer?.cancel();
    _timer = Timer(silence, _fire);
  }

  void _fire() {
    if (_disposed) return;
    final quiet = _monotonic() - _lastTouch;
    // Timers may fire a hair early, so only a clearly shorter elapsed time means the
    // process was suspended; anything close to the configured silence is a real loss.
    if (quiet * 10 < silence * 9) {
      // The timer ran on wall clock while the process was suspended. Re-arm for the
      // remainder instead of declaring the transport dead.
      suspendSwallowed += 1;
      _timer = Timer(silence - quiet, _fire);
      return;
    }
    onLost();
  }

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
  }
}
