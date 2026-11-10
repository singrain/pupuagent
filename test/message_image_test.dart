import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/companion_image.dart';

/// 历史消息里的图要能带着元信息出来，也要能单独取回正文。
/// 以前这两条都没有：消息只留文字，纯图片消息整条消失。
void main() {
  test('a message carries image references and its own id', () {
    final message = CompanionMessage(
      'user',
      '这张图是什么',
      id: 'msg-1',
      images: const [
        CompanionImageRef(index: 0, mimeType: 'image/png'),
      ],
    );

    expect(message.id, 'msg-1');
    expect(message.hasImages, isTrue);
    expect(message.images.single.index, 0);
    expect(message.images.single.mimeType, 'image/png');
  });

  test('a message with no pictures says so instead of looking broken', () {
    const message = CompanionMessage('assistant', '好的');
    expect(message.hasImages, isFalse);
    expect(message.images, isEmpty);
  });

  test('an image reference survives a round trip through the wire shape', () {
    final ref = CompanionImageRef.fromJson({'index': 2, 'mimeType': 'image/jpeg'});
    expect(ref.index, 2);
    expect(ref.mimeType, 'image/jpeg');
  });

  // 刚发出去的图就在手上，没必要先空一块再去后端取。
  test('a freshly sent picture can carry its own bytes', () {
    final ref = CompanionImageRef(
      index: 0,
      mimeType: 'image/png',
      bytes: Uint8List.fromList([1, 2, 3]),
    );
    expect(ref.bytes, isNotNull);
    expect(ref.bytes!.length, 3);
  });

  test('a picture read back from history has no local bytes', () {
    final ref = CompanionImageRef.fromJson({'index': 0, 'mimeType': 'image/png'});
    expect(ref.bytes, isNull);
  });

  test('no loader registered means the picture is unavailable, not a crash', () async {
    CompanionImageLoader.register(null);
    expect(await CompanionImageLoader.load('s', 'm', 0), isNull);
  });
}
