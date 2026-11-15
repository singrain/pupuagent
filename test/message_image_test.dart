import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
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

  // 这一轮结束时，本地那版（带图）会被换成后端那版（只有 id、不带图）。
  // 那一刻不能把已显示的图扔掉再重取，否则屏幕会闪一下。
  testWidgets('an adopted message keeps the picture already on screen', (
    tester,
  ) async {
    final bytes = Uint8List.fromList([137, 80, 78, 71]);
    CompanionImageLoader.register((_, _, _) async {
      fail('the picture is already here, it must not be fetched again');
    });
    addTearDown(() => CompanionImageLoader.register(null));

    Widget host({required String messageId, Uint8List? initialBytes}) =>
        MaterialApp(
          home: CompanionImage(
            sessionId: 's',
            messageId: messageId,
            index: 0,
            initialBytes: initialBytes,
          ),
        );

    await tester.pumpWidget(host(messageId: '', initialBytes: bytes));
    await tester.pump();

    // 后端那版来了：有了 id，但没有本地字节。
    await tester.pumpWidget(host(messageId: 'msg-1'));
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  test('no loader registered means the picture is unavailable, not a crash', () async {
    CompanionImageLoader.register(null);
    expect(await CompanionImageLoader.load('s', 'm', 0), isNull);
  });

  // 取图卡住时不能把一块灰永远留在屏上。后端以前把取图排在一整轮回答后面，
  // 那一轮跑几分钟，屏幕上就是几分钟的空块；应答要是丢了，它就是永久的。
  // 一次落空多半是赶上了：图刚写进会话，索引或文件还没跟上。不能等人去滑动
  // 或者切个会话再来一次——隔一小会儿自己再问，屏幕上的图就该出来了。
  testWidgets('a picture that missed the first time comes in by itself', (
    tester,
  ) async {
    var calls = 0;
    CompanionImageLoader.register((_, _, _) {
      calls += 1;
      // 第一次永远不回来，第二次给真的。
      if (calls == 1) return Completer<CompanionImageData?>().future;
      return Future.value(
        CompanionImageData(Uint8List.fromList([1, 2, 3]), 'image/png'),
      );
    });
    addTearDown(() => CompanionImageLoader.register(null));

    await tester.pumpWidget(
      const MaterialApp(
        home: CompanionImage(sessionId: 's', messageId: 'm', index: 0),
      ),
    );
    await tester.pump();
    expect(find.byType(Image), findsNothing);

    await tester.pump(const Duration(seconds: 15));
    await tester.pump(const Duration(seconds: 2));
    expect(find.byType(Image), findsOneWidget);
  });

  // 两次都落空才叫真的取不到：这时给一句话，而且点一下还能再试。
  testWidgets('a picture that keeps failing says so and can be retried', (
    tester,
  ) async {
    var calls = 0;
    CompanionImageLoader.register((_, _, _) {
      calls += 1;
      if (calls <= 2) return Completer<CompanionImageData?>().future;
      return Future.value(
        CompanionImageData(Uint8List.fromList([1, 2, 3]), 'image/png'),
      );
    });
    addTearDown(() => CompanionImageLoader.register(null));

    await tester.pumpWidget(
      const MaterialApp(
        home: CompanionImage(sessionId: 's', messageId: 'm', index: 0),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 15));
    await tester.pump(const Duration(seconds: 2));
    await tester.pump(const Duration(seconds: 15));
    expect(find.text('这张图暂时打不开'), findsOneWidget);

    await tester.tap(find.text('这张图暂时打不开'));
    await tester.pump();
    await tester.pump();
    expect(find.byType(Image), findsOneWidget);
  });
}
