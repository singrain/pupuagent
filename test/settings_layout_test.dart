import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/pupu_settings.dart';
import 'package:pupu/widgets/remote_settings.dart';

class _SettingsFixture extends PreviewHarness {
  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async => {
    'enabled': true,
    'localURL': 'http://127.0.0.1:39431',
    'publicURL': 'https://pupu-preview.example',
    'devices': [
      {'id': 'fixture-device', 'expires': null},
    ],
  };
}

void main() {
  testWidgets(
    'grouped settings fit small and expanded widths, with advanced connection controls folded away',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      await tester.runAsync(() async {
        final font = FontLoader('SettingsPreview');
        font.addFont(
          Future.value(
            ByteData.sublistView(
              await File('/System/Library/Fonts/STHeiti Light.ttc')
                  .readAsBytes(),
            ),
          ),
        );
        await font.load();
      });
      final boundary = GlobalKey();
      final revoked = <String>[];
      for (final width in [340.0, 920.0]) {
        tester.view.physicalSize = Size(width, 850);
        await tester.pumpWidget(
          MaterialApp(
            theme: ThemeData(
              fontFamily: 'SettingsPreview',
              colorScheme: ColorScheme.fromSeed(
                seedColor: const Color(0xFF77BFE8),
              ),
            ),
            home: Scaffold(
              body: RepaintBoundary(
                key: boundary,
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: PupuSettings(
                    trustedOperations: const [
                      {
                        'id': 'fixture-grant',
                        'label': '允许 Pupu 在沙箱外运行这条命令？',
                        'scope': '工作目录：/fixture/project\n命令：git status',
                      },
                    ],
                    onRevokeOperationTrust: revoked.add,
                    displayMode: 'desktop',
                    onDisplayMode: (_) {},
                    shortcut: 'control',
                    longPress: true,
                    onShortcut: (_) {},
                    onLongPress: (_) {},
                    onAction: (_) {},
                    onKeyboardSettings: () {},
                    folders: const ['/example/project'],
                    foldersBusy: false,
                    foldersError: null,
                    onReloadFolders: () {},
                    onAddFolders: () {},
                    onRemoveFolder: (_) {},
                    remoteSettings: RemoteSettings(harness: _SettingsFixture()),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        await tester.ensureVisible(find.text('取消始终允许'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('取消始终允许'));
        expect(revoked.last, 'fixture-grant');
        expect(tester.takeException(), isNull);
        await tester.ensureVisible(find.text('高级连接设置'));
        await tester.pumpAndSettle();
        expect(find.text('保存地址'), findsNothing);
        expect(find.textContaining('默认永久'), findsOneWidget);
        expect(tester.takeException(), isNull);
        final render =
            boundary.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        await tester.runAsync(() async {
          final image = await render.toImage(pixelRatio: 2);
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await File('.dev/qa/settings-${width.toInt()}.png')
              .writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
        });
        await tester.pumpWidget(const SizedBox());
      }
    },
  );
}
