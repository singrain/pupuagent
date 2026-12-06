import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/companion_image.dart';

void main() {
  testWidgets('a reused row shows the new message image', (tester) async {
    CompanionImageLoader.register(
      (sessionId, messageId, index) async => messageId == 'a'
          ? CompanionImageData(Uint8List.fromList([1, 2, 3]), 'image/png')
          : CompanionImageData(Uint8List.fromList([4, 5, 6, 7, 8]), 'image/png'),
    );

    Widget wrap(String id) => MaterialApp(
          home: Scaffold(
            body: CompanionImage(sessionId: 's', messageId: id, index: 0),
          ),
        );

    await tester.pumpWidget(wrap('a'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(_bytesOf(tester).length, 3);

    // 列表复用了同一行，但这条已经是另一张图了。
    await tester.pumpWidget(wrap('b'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(
      _bytesOf(tester).length,
      5,
      reason: 'the row must drop the previous picture and fetch the new one',
    );
  });

  testWidgets('an id that arrives later loads without scrolling', (tester) async {
    // 刚发出的消息还没有 id：这时候不该去要图（要了也会落空、还会被当成
    // 「打不开」写死）。等真 id 到了要自己补上，不能等人去滚动重建。
    var calls = <String>[];
    CompanionImageLoader.register((sessionId, messageId, index) async {
      calls.add(messageId);
      return CompanionImageData(Uint8List.fromList([9, 9, 9, 9]), 'image/png');
    });

    Widget wrap(String id) => MaterialApp(
          home: Scaffold(
            body: CompanionImage(sessionId: 's', messageId: id, index: 0),
          ),
        );

    await tester.pumpWidget(wrap(''));
    await tester.pump();
    expect(calls, isEmpty, reason: 'an empty id is not a question worth asking');
    expect(find.byType(Image), findsNothing, reason: 'placeholder, not a fake image');

    await tester.pumpWidget(wrap('real'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(calls, ['real']);
    expect(_bytesOf(tester).length, 4);
  });
}

Uint8List _bytesOf(WidgetTester tester) {
  final image = tester.widget<Image>(find.byType(Image));
  return (image.image as MemoryImage).bytes;
}
