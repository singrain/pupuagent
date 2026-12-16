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
    // The bottom of settings reads the package version; unmocked it stays empty.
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
                    onWeixin: (action, {ticket, verification}) async => {},
                    channelStatus: const {
                      'channels': [
                        {'channelId': 'weixin', 'status': 'disabled'},
                      ],
                    },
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
        expect(find.text('微信扫码连接'), findsOneWidget);
        // The version sits outside collapsed groups: visible without expanding.
        expect(find.text('0.1.0 (1)'), findsOneWidget);
        // Permissions & data collapsed by default: expand to see the always-allow list.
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
        await tester.ensureVisible(find.text('网页连接'));
        await tester.pumpAndSettle();
        expect(find.byType(RemoteSettings), findsNothing);
        expect(find.text('网页连接'), findsOneWidget);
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

  testWidgets('设置页按使用频率分组，而且从上到下的顺序是稳定的', (tester) async {
    // The grouping is what this reorder guards; existence alone is not enough —
    // order matters, so compare y.
    tester.view.physicalSize = const Size(920, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Padding(
            padding: const EdgeInsets.all(16),
            child: PupuSettings(
              displayMode: 'desktop',
              onDisplayMode: (_) {},
              shortcut: 'control',
              longPress: true,
              onShortcut: (_) {},
              onLongPress: (_) {},
              onAction: (_) {},
              onKeyboardSettings: () {},
              folders: const [],
              foldersBusy: false,
              foldersError: null,
              onReloadFolders: () {},
              onAddFolders: () {},
              onRemoveFolder: (_) {},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    const labels = [
      '外观与显示',
      '语音输入',
      '模型',
      '能力',
      '连接',
      '推送渠道',
      '权限与数据',
    ];
    var previous = double.negativeInfinity;
    for (final label in labels) {
      final finder = find.text(label);
      expect(finder, findsOneWidget, reason: '缺少分组：$label');
      final y = tester.getTopLeft(finder).dy;
      expect(y, greaterThan(previous), reason: '$label 不在应在的位置');
      previous = y;
    }
    // The old two group names must not come back: splitting them is the reorder.
    expect(find.text('陪伴方式'), findsNothing);
    expect(find.text('随身连接'), findsNothing);
    // Abilities now have their own group, not under connections.
    expect(find.text('能力与连接'), findsNothing);
    expect(find.text('连接与能力'), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('组标题和组内文字在同一条竖线上', (tester) async {
    // Group titles used to be indented 2 vs content 16; the title looked outside
    // the box.
    tester.view.physicalSize = const Size(920, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Padding(
            padding: const EdgeInsets.all(16),
            child: PupuSettings(
              displayMode: 'desktop',
              onDisplayMode: (_) {},
              shortcut: 'control',
              longPress: true,
              onShortcut: (_) {},
              onLongPress: (_) {},
              onAction: (_) {},
              onKeyboardSettings: () {},
              folders: const [],
              foldersBusy: false,
              foldersError: null,
              onReloadFolders: () {},
              onAddFolders: () {},
              onRemoveFolder: (_) {},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final labelX = tester.getTopLeft(find.text('外观与显示')).dx;
    final rowX = tester.getTopLeft(find.text('显示模式')).dx;
    expect((labelX - rowX).abs(), lessThan(1.0));
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('设置项是标签左、控件右，而不是上下两行', (tester) async {
    // Two-line rows double each item's height; only four or five fit per screen.
    tester.view.physicalSize = const Size(920, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Padding(
            padding: const EdgeInsets.all(16),
            child: PupuSettings(
              displayMode: 'desktop',
              onDisplayMode: (_) {},
              shortcut: 'control',
              longPress: true,
              onShortcut: (_) {},
              onLongPress: (_) {},
              onAction: (_) {},
              onKeyboardSettings: () {},
              folders: const [],
              foldersBusy: false,
              foldersError: null,
              onReloadFolders: () {},
              onAddFolders: () {},
              onRemoveFolder: (_) {},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final label = tester.getCenter(find.text('显示模式'));
    final control = tester.getCenter(find.byType(SegmentedButton<String>));
    // Same row means close y; stacked would differ by half a row.
    expect((label.dy - control.dy).abs(), lessThan(12));
    // And the control sits to the right of the label.
    expect(control.dx, greaterThan(label.dx));
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
