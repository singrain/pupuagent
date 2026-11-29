import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:pupu/widgets/pupu_settings.dart';
import 'package:pupu/widgets/remote_settings.dart';

void main() {
  setUp(() {
    // 设置页最底部现在会读包版本；测试里不 mock 的话它一直拿不到值。
    PackageInfo.setMockInitialValues(
      appName: 'Pupu',
      packageName: 'com.personalagent.pupu',
      version: '0.1.0',
      buildNumber: '1',
      buildSignature: '',
    );
  });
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
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        // 权限与数据默认收起：先展开再看里面的始终允许列表。
        await tester.ensureVisible(find.text('权限与数据'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('权限与数据'));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('允许 Pupu 在沙箱外运行这条命令？'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('允许 Pupu 在沙箱外运行这条命令？'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('取消始终允许'));
        await tester.pumpAndSettle();
        expect(revoked.last, 'fixture-grant');
        expect(tester.takeException(), isNull);
        await tester.ensureVisible(find.text('手机远程连接'));
        await tester.pumpAndSettle();
        expect(find.byType(RemoteSettings), findsNothing);
        expect(find.text('手机远程连接'), findsOneWidget);
        expect(tester.takeException(), isNull);
        // 最底部应该有一行小字版本号，而且不影响任何已有的分组。
        await tester.ensureVisible(find.textContaining('0.1.0'));
        await tester.pumpAndSettle();
        expect(find.text('0.1.0 (1)'), findsOneWidget);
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
