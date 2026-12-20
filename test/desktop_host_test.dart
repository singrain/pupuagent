import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/desktop_host.dart';

void main() {
  test('paths v1 rejects missing and mistyped native responses', () {
    const paths = {
      'node': 'node',
      'harness': 'server',
      'data': 'home',
      'roots': <String>[],
    };
    expect(DesktopPaths.decode(paths).timeZone, isNull);
    expect(DesktopPaths.decode({...paths, 'timeZone': 'UTC'}).timeZone, 'UTC');
    for (final field in paths.keys) {
      expect(
        () => DesktopPaths.decode({...paths}..remove(field)),
        throwsFormatException,
      );
      expect(
        () => DesktopPaths.decode({...paths, field: 42}),
        throwsFormatException,
      );
    }
    expect(() => DesktopPaths.decode(null), throwsFormatException);
    expect(
      () => DesktopPaths.decode({
        ...paths,
        'roots': [false],
      }),
      throwsFormatException,
    );
  });
}
