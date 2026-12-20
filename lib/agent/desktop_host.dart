import 'dart:io';

enum DesktopHost {
  macOS(nativeDesktop: true, scopedCredentials: false),
  windows(nativeDesktop: false, scopedCredentials: true);

  const DesktopHost({
    required this.nativeDesktop,
    required this.scopedCredentials,
  });

  final bool nativeDesktop;
  final bool scopedCredentials;

  static DesktopHost get current => Platform.isWindows ? windows : macOS;
}
