import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/companion_image.dart';

/// History images carry metadata and bytes can be fetched separately.
/// Before, image-only messages vanished.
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

  // A just-sent image is in hand: no blank placeholder first.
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

  // At turn end the local copy (with image) becomes the backend copy (id, no
  // bytes); must not flash the image away.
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

    // The backend copy arrives: id but no local bytes.
    await tester.pumpWidget(host(messageId: 'msg-1'));
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  test('no loader registered means the picture is unavailable, not a crash', () async {
    CompanionImageLoader.register(null);
    expect(await CompanionImageLoader.load('s', 'm', 0), isNull);
  });

  // A stuck fetch must not leave a grey block forever; one miss is usually just-written
  // image, so retry shortly on our own.
  testWidgets('a picture that missed the first time comes in by itself', (
    tester,
  ) async {
    var calls = 0;
    CompanionImageLoader.register((_, _, _) {
      calls += 1;
      // First call never returns, the second gives the real one.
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

  // Only two misses is really missing: say so and allow a tap retry.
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
