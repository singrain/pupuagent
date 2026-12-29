import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/pupu_settings.dart';

void main() {
  testWidgets('点「去授权」会触发回调', (tester) async {
    var tapped = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PupuSettings(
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
            trustedOperations: const [],
            onRevokeOperationTrust: (_) {},
            onRequestScreenPermission: () => tapped += 1,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Permissions & data collapsed by default: expand first.
    await tester.ensureVisible(find.text('权限与数据'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('权限与数据'));
    await tester.pumpAndSettle();

    expect(find.text('去授权'), findsOneWidget, reason: '展开后应该能看到这个按钮');
    await tester.ensureVisible(find.text('去授权'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('去授权'));
    await tester.pump();

    expect(tapped, 1, reason: '点了就应该调用一次');
  });

  testWidgets('resource grants are shown first and legacy exact grants stay folded', (tester) async {
    final items = <Map<String, dynamic>>[
      {
        'id': 'app-chatgpt',
        'label': '电脑操作 · ChatGPT',
        'scope': '允许读取和操作 ChatGPT 窗口：点击、输入、滚动等。',
        'kind': 'desktop-app',
      },
      for (var i = 0; i < 8; i++)
        {
          'id': 'exact-$i',
          'label': '允许 Pupu 执行操作 $i？',
          'scope': '单次精确参数授权 $i',
          'kind': 'exact',
        },
    ];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PupuSettings(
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
            trustedOperations: items,
            onRevokeOperationTrust: (_) {},
            onRequestScreenPermission: () {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('权限与数据'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('权限与数据'));
    await tester.pumpAndSettle();

    expect(find.text('电脑操作 · ChatGPT'), findsOneWidget);
    expect(find.text('允许 Pupu 执行操作 0？'), findsNothing);
    final expand = find.text('查看全部 9 项授权');
    await tester.ensureVisible(expand);
    await tester.tap(expand);
    await tester.pumpAndSettle();
    expect(find.text('允许 Pupu 执行操作 0？'), findsOneWidget);
    expect(find.text('电脑操作 · ChatGPT'), findsOneWidget);
  });
}
