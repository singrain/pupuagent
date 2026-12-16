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
        // 版本号在折叠组外面：不展开也应该看得见。
        expect(find.text('0.1.0 (1)'), findsOneWidget);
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
    // 分组本身是这次重排要守的东西：它决定了用户要滚多久才找到自己要改的那项。
    // 只断言存在还不够——顺序变了同样是回归，所以比 y 坐标。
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
    // 老的两个分组名不能回来：拆开它们就是这次重排本身。
    expect(find.text('陪伴方式'), findsNothing);
    expect(find.text('随身连接'), findsNothing);
    // 能力已经单独成组，不能再和连接合在一个标题下。
    expect(find.text('能力与连接'), findsNothing);
    expect(find.text('连接与能力'), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('组标题和组内文字在同一条竖线上', (tester) async {
    // 之前组标题缩在 2，面板内容在 4+12=16，左边缘差 14，
    // 标题看起来是“悬”在框外面的。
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
    // 上下两行会把每一项的高度翻倍，一屏只看得到四五项。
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
    // 同一行意味着纵向位置接近；上下排会差出半个行高。
    expect((label.dy - control.dy).abs(), lessThan(12));
    // 而且控件应该在标签右边——否则两个挤在一行也没意义。
    expect(control.dx, greaterThan(label.dx));
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
