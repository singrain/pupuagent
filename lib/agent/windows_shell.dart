import 'package:flutter/services.dart';

class WindowsShell {
  static const _shell = MethodChannel('pupu/windows');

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

  static Future<String?> pickFile() => _shell.invokeMethod<String>('pickFile');
  static Future<void> dictate() => _shell.invokeMethod<void>('dictate');
  static Future<void> speak(String text) =>
      _shell.invokeMethod<void>('speak', text);
  static Future<List<String>?> windows() =>
      _shell.invokeListMethod<String>('windows');
  static Future<bool?> arrange(int index, String action) =>
      _shell.invokeMethod<bool>('arrange', {'index': index, 'action': action});
  static Future<String?> pickSpace() =>
      _shell.invokeMethod<String>('pickSpace');
  static Future<void> togglePet() => _shell.invokeMethod<void>('togglePet');
  static Future<void> showChat() => _shell.invokeMethod<void>('showChat');
}
