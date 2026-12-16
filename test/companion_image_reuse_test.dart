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

    // The list reused the row but this is already a different image.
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
    // A fresh message has no id: don't fetch yet (it would fail and stick as broken);
    // fetch once the id arrives, without waiting for a rebuild.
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
