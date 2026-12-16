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
}
