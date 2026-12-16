import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/message_markdown.dart';

void main() {
  test('pupu:// 是应用内动作，不是外部链接', () {
    // A wrong judgement means the click goes to the browser and nothing happens.
    expect(isInAppLink('pupu://model-setup'), isTrue);
    expect(isInAppLink('pupu://anything'), isTrue);
  });

  test('普通链接不被当成应用内动作', () {
    expect(isInAppLink('https://example.com'), isFalse);
    expect(isInAppLink('http://127.0.0.1:8080/x'), isFalse);
    expect(isInAppLink('mailto:a@b.c'), isFalse);
    expect(isInAppLink(''), isFalse);
    expect(isInAppLink('not a url'), isFalse);
  });

  test('大小写不同也算同一个 scheme', () {
    expect(isInAppLink('PUPU://model-setup'), isTrue);
  });
}
