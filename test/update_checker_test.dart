import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/update_checker.dart';

void main() {
  group('version comparison', () {
    test('walks each segment as a number', () {
      expect(compareVersions('0.1.2', '0.1.1'), 1);
      expect(compareVersions('0.1.1', '0.1.1'), 0);
      expect(compareVersions('0.1.0', '0.1.1'), -1);
      // 位数字符串比较会在这里翻车：'0.1.10' < '0.1.9' 按字典序成立。
      expect(compareVersions('0.1.10', '0.1.9'), 1);
      expect(compareVersions('1.0', '0.9.9'), 1);
    });

    test('missing segments count as zero', () {
      expect(compareVersions('0.2', '0.2.0'), 0);
      expect(compareVersions('0.2.1', '0.2'), 1);
    });
  });

  group('release parsing', () {
    final checker = UpdateChecker();

    Map<String, dynamic> release({String tag = 'v0.1.2', String body = '', List<Map>? assets}) => {
      'tag_name': tag,
      'body': body,
      'assets': assets ?? [
        {
          'name': 'Pupu-0.1.2-abcd-arm64-macOS15.dmg',
          'browser_download_url': 'https://example.com/pupu.dmg',
          'size': 1234,
        },
      ],
    };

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
        () => checker.parse(release(assets: const []), '0.1.1'),
        throwsA(isA<UpdateFailure>()),
      );
    });

    test('the checksum is read out of the notes when present', () {
      const sha = 'e4d9947fcec2811dbf54ac8745722effa53941cdde0a9b4ca069b93283d7e296';
      final update = checker.parse(release(body: 'SHA-256 `$sha`'), '0.1.1');
      expect(update!.sha256, sha);
    });

    test('no checksum in the notes leaves it empty instead of guessing', () {
      final update = checker.parse(release(body: 'just prose'), '0.1.1');
      expect(update!.sha256, isEmpty);
    });
  });
}
