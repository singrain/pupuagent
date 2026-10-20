import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/pupu_icon.dart';

void main() {
  testWidgets(
    'settings hover matches session hover pixels and preserves rounded corners',
    (tester) async {
      final sessionKey = GlobalKey(), settingsKey = GlobalKey();
      Widget row(GlobalKey key, String title, PupuSymbol symbol) => SizedBox(
        width: 280,
        height: 56,
        child: RepaintBoundary(
          key: key,
          child: Material(
            color: Colors.white,
            child: PupuNavigationTile(
              title: Text(title),
              leading: PupuIcon(symbol),
              onTap: () {},
            ),
          ),
        ),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: PupuTheme.light(),
          home: Scaffold(
            body: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                row(sessionKey, '会话', PupuSymbol.chat),
                row(settingsKey, '设置', PupuSymbol.settings),
              ],
            ),
          ),
        ),
      );
      final pointer = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await pointer.addPointer(location: const Offset(500, 400));
      addTearDown(pointer.removePointer);
      Future<List<int>> sample(GlobalKey key, int x, int y) async {
        late List<int> result;
        await tester.runAsync(() async {
          final render =
              key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await render.toImage();
          final data = (await image.toByteData(
            format: ui.ImageByteFormat.rawRgba,
          ))!;
          final bytes = Uint8List.view(data.buffer);
          final index = (y * image.width + x) * 4;
          result = bytes.sublist(index, index + 4);
          image.dispose();
        });
        return result;
      }

      final white = await sample(sessionKey, 2, 2);
      await pointer.moveTo(tester.getCenter(find.byKey(sessionKey)));
      await tester.pumpAndSettle();
      final reference = await sample(sessionKey, 5, 28);
      expect(reference, isNot(white));
      expect(await sample(sessionKey, 0, 0), white);
      await pointer.moveTo(tester.getCenter(find.byKey(settingsKey)));
      await tester.pumpAndSettle();
      expect(await sample(settingsKey, 5, 28), reference);
      expect(await sample(settingsKey, 0, 0), white);
      expect(await sample(sessionKey, 5, 28), white);
      // Settings use several Flutter control families. Verify the actual ink,
      // rather than only checking that their theme parameters are identical.
      final controls = <Widget>[
        ListTile(title: const Text('Model'), onTap: () {}),
        SwitchListTile(
          title: const Text('Voice'),
          value: false,
          onChanged: (_) {},
          shape: PupuTheme.controlShape,
        ),
        PupuSelect<String>(
          value: 'ctrl',
          items: const [
            DropdownMenuItem(value: 'ctrl', child: Text('Control')),
          ],
          onChanged: (_) {},
          icon: const Icon(Icons.expand_more),
        ),
        const PupuDisclosure(
          title: Text('Advanced'),
          children: [Text('Details')],
        ),
        TextButton(onPressed: () {}, child: const Text('Add folder')),
        IconButton(onPressed: () {}, icon: const Icon(Icons.copy)),
      ];
      for (final control in controls) {
        final key = GlobalKey();
        await pointer.moveTo(const Offset(500, 400));
        await tester.pumpWidget(
          MaterialApp(
            theme: PupuTheme.light(),
            home: Scaffold(
              body: SizedBox(
                width: 280,
                height: 56,
                child: RepaintBoundary(
                  key: key,
                  child: Material(color: Colors.white, child: control),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await pointer.moveTo(tester.getCenter(find.byKey(key)));
        await tester.pumpAndSettle();
        expect(
          await sample(key, 5, 28),
          reference,
          reason: '${control.runtimeType} should share navigation hover',
        );
        expect(
          await sample(key, 0, 0),
          white,
          reason: '${control.runtimeType} should keep a rounded corner',
        );
      }
      final tiles = tester.widgetList<ListTile>(find.byType(ListTile)).toList();
      expect(tiles, isEmpty);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
