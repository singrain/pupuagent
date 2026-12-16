import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/update_checker.dart';

const _shaNew = '5e8cb8eba0aeb0fc740a1c3e445bbf943fa5489546f0303770036918813edac9';
const _shaOld = 'e4d9947fcec2811dbf54ac8745722effa53941cdde0a9b4ca069b93283d7e296';

Map<String, dynamic> release({
  String tag = 'v0.1.2',
  String body = '',
  bool withDmg = true,
  String? digest,
}) =>
    {
      'tag_name': tag,
      'body': body,
      'assets': [
        if (withDmg)
          {
            'name': 'Pupu-0.1.2-abcd-arm64-macOS15.dmg',
            'browser_download_url': 'https://example.com/pupu.dmg',
            'size': 1234,
            'digest': ?digest,
          },
      ],
    };

void main() {
  final checker = UpdateChecker();

  group('version comparison', () {
    test('walks each segment as a number', () {
      expect(compareVersions('0.1.2', '0.1.1'), 1);
      expect(compareVersions('0.1.1', '0.1.1'), 0);
      expect(compareVersions('0.1.0', '0.1.1'), -1);
      // String compare fails here: '0.1.10' < '0.1.9' lexicographically.
      expect(compareVersions('0.1.10', '0.1.9'), 1);
      expect(compareVersions('1.0', '0.9.9'), 1);
    });

    test('missing segments count as zero', () {
      expect(compareVersions('0.2', '0.2.0'), 0);
      expect(compareVersions('0.2.1', '0.2'), 1);
    });
  });

  group('release parsing', () {
    test('a newer tag yields the dmg asset', () {
      final update = checker.parse(release(), '0.1.1');
      expect(update, isNotNull);
      expect(update!.version, '0.1.2');
      expect(update.url, endsWith('pupu.dmg'));
      expect(update.size, 1234);
    });

    test('the same or older tag is not an update', () {
      expect(checker.parse(release(tag: 'v0.1.1'), '0.1.1'), isNull);
      expect(checker.parse(release(tag: 'v0.1.0'), '0.1.1'), isNull);
    });

    test('a release without a dmg is an error, not a silent no-update', () {
      expect(
        () => checker.parse(release(withDmg: false), '0.1.1'),
        throwsA(isA<UpdateFailure>()),
      );
    });
  });

  group('checksum source', () {
    test('the asset digest is used, so the body can stay empty', () {
      final update = checker.parse(release(digest: 'sha256:$_shaNew'), '0.1.1');
      expect(update!.sha256, _shaNew);
    });

    test('older releases without a digest fall back to the notes', () {
      final update = checker.parse(
        release(body: 'SHA-256 `$_shaOld`'),
        '0.1.1',
      );
      expect(update!.sha256, _shaOld);
    });

    test('no checksum anywhere leaves it empty instead of guessing', () {
      final update = checker.parse(release(body: 'just prose'), '0.1.1');
      expect(update!.sha256, isEmpty);
    });
  });
}
