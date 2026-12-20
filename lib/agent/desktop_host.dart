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

/// Version 1 of pupu/data.paths. Windows uses the system time zone in Node.
class DesktopPaths {
  DesktopPaths._(this.node, this.harness, this.data, this.roots, this.timeZone);

  final String node, harness, data;
  final List<String> roots;
  final String? timeZone;

  factory DesktopPaths.decode(Map<String, dynamic>? values) {
    String requiredPath(String field) {
      final path = values?[field];
      if (path is! String || path.isEmpty || path.contains('\x00')) {
        throw FormatException('Invalid desktop path field: $field');
      }
      return path;
    }

    final roots = values?['roots'];
    final zone = values?['timeZone'];
    if (roots is! List ||
        roots.any((root) => root is! String) ||
        (zone != null && zone is! String)) {
      throw const FormatException('Invalid desktop paths response');
    }
    return DesktopPaths._(
      requiredPath('node'),
      requiredPath('harness'),
      requiredPath('data'),
      List<String>.unmodifiable(roots),
      zone as String?,
    );
  }
}
