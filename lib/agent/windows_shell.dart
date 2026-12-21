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

  static Future<String?> pickSpace() =>
      _shell.invokeMethod<String>('pickSpace');
  static Future<void> togglePet() => _shell.invokeMethod<void>('togglePet');
  static Future<void> showChat() => _shell.invokeMethod<void>('showChat');
}
