import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class WindowsShell {
  static const _shell = MethodChannel('pupu/windows');

  static Future<int> loginStart([bool? enabled]) async =>
      await _shell.invokeMethod<int>('loginStart', enabled) ?? -1;

  static Future<void> trayLabels(String open, String pet, String quit) =>
      _shell.invokeMethod<void>('trayLabels', {
        'open': open,
        'pet': pet,
        'quit': quit,
      });

  static Future<bool> notifyInTray(String hint) async =>
      await _shell.invokeMethod<bool>('notifyInTray', hint) ?? false;

  static Future<void> openSpace(String address) async {
    final uri = Uri.tryParse(address);
    final localSpace = uri != null &&
        uri.scheme == 'http' &&
        uri.host == '127.0.0.1' &&
        uri.hasPort &&
        uri.path == '/local-space' &&
        uri.query.isEmpty &&
        RegExp(r'^[a-zA-Z0-9_-]{43}$').hasMatch(uri.fragment);
    final sharedSpace = uri != null &&
        uri.scheme == 'http' &&
        uri.host == '127.0.0.1' &&
        uri.hasPort &&
        uri.path == '/boards' &&
        const ['', 'dialog=create', 'dialog=join'].contains(uri.query);
    if (!localSpace && !sharedSpace) {
      throw const FormatException('Invalid space address');
    }
    if (await _shell.invokeMethod<bool>('openSpace', address) != true) {
      await open(address);
    }
  }

  static Future<void> openLocalPath(String path) async {
    if (path.isEmpty || !RegExp(r'^[A-Za-z]:[\\/]').hasMatch(path)) {
      throw const FormatException('Invalid local path');
    }
    await _shell.invokeMethod<void>('openLocalPath', {'path': path});
  }

  static Future<void> open(String address) async {
    final url = Uri.parse(address);
    if (url.host.isEmpty ||
        url.userInfo.isNotEmpty ||
        !(url.scheme == 'https' ||
            (url.scheme == 'http' && url.host == '127.0.0.1' && url.hasPort))) {
      throw FormatException('Invalid address');
    }
    await _shell.invokeMethod<void>('openURL', url.toString());
  }

  static Future<List<String>> pickAttachments() async =>
      await _shell.invokeListMethod<String>('pickAttachments') ?? [];
  static Future<Object?> pasteAttachments() =>
      _shell.invokeMethod<Object>('pasteAttachments');
  static void onDrop(Future<void> Function(List<String>)? receive) {
    _shell.setMethodCallHandler(
      receive == null
          ? null
          : (call) async {
              if (call.method == 'dropAttachments') {
                await receive((call.arguments as List).cast<String>());
              }
            },
    );
  }

  static Future<String?> pickFile() => _shell.invokeMethod<String>('pickFile');
  static Future<void> dictate() => _shell.invokeMethod<void>('dictate');
  static Future<void> speak(String text) =>
      _shell.invokeMethod<void>('speak', text);
  static Future<List<String>?> windows() =>
      _shell.invokeListMethod<String>('windows');
  static Future<List<Map<String, String>>> controls(
    int index,
    String action,
  ) async {
    final rows = await _shell.invokeListMethod<Object?>('controls', {
      'index': index,
      'action': action,
    });
    return [
      for (final row in rows ?? const []) Map<String, String>.from(row as Map),
    ];
  }

  static Future<bool?> pressControl(int index, Map<String, String> control) =>
      _shell.invokeMethod<bool>('pressControl', {
        'index': index,
        'action': 'pressButton',
        'id': control['id'],
        'name': control['name'],
      });

  static Future<bool?> arrange(int index, String action) =>
      _shell.invokeMethod<bool>('arrange', {'index': index, 'action': action});
  static Future<String?> pickSpace() =>
      _shell.invokeMethod<String>('pickSpace');
  static Future<void> petBusy(bool busy) async {
    if (defaultTargetPlatform != TargetPlatform.windows) return;
    try {
      await _shell.invokeMethod<void>('petBusy', busy);
    } on MissingPluginException {
      return;
    } on PlatformException {
      return;
    }
  }

  static Future<void> togglePet() => _shell.invokeMethod<void>('togglePet');
  static Future<void> showChat() => _shell.invokeMethod<void>('showChat');
}
