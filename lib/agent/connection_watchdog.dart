import 'dart:async';

/// Monitors transport activity, never the total duration of an agent task.
class ConnectionWatchdog {
  ConnectionWatchdog(this.onLost, {this.silence = const Duration(seconds: 45)});
  final void Function() onLost;
  final Duration silence;
  Timer? _timer;
  void touch() {
    _timer?.cancel();
    _timer = Timer(silence, onLost);
  }

  void dispose() => _timer?.cancel();
}
