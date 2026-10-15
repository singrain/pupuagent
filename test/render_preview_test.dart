import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';

void main() {
  testWidgets('render the desktop-size interaction card without overflow', (
    tester,
  ) async {
    const desktop = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.runAsync(() async {
      final textFont = FontLoader('.AppleSystemUIFont');
      textFont.addFont(
        Future.value(
          ByteData.sublistView(
            await File('/System/Library/Fonts/STHeiti Light.ttc').readAsBytes(),
          ),
        ),
      );
      await textFont.load();
      final icons = FontLoader('MaterialIcons');
      icons.addFont(
        Future.value(
          ByteData.sublistView(
            await File(
              '.dev/flutter/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
            ).readAsBytes(),
          ),
        ),
      );
      await icons.load();
    });
    final boundary = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: PupuApp(harness: PreviewHarness()),
      ),
    );
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));
    expect(find.byType(TextField), findsOneWidget);
    expect(tester.takeException(), isNull);
    final render =
        boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await render.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = File('.dev/qa/pupu-interaction-preview.png');
      await file.parent.create(recursive: true);
      await file.writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
    await tester.pumpWidget(const SizedBox());
  });
}
