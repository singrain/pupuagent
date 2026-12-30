import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/portable_backup.dart';

class _BackupHarness extends PreviewHarness {
  final folders = ['/backup', '/key', '/snapshot', '/matching'];
  final calls = <(String, String, bool)>[];
  @override
  Future<String?> pickBackupFolder() async => folders.removeAt(0);

  @override
  Future<Map<String, dynamic>> portableBackup(
    String folder,
    String vault,
    bool restore, {
    List<String> include = const [],
  }) async {
    calls.add((folder, vault, restore));
    return {
      'target': '/new-data',
      'skipped': ['demo'],
    };
  }
}

void main() {
  testWidgets(
    'backup and restore require two folder selections and a separate confirmation',
    (tester) async {
      final harness = _BackupHarness();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: ListView(children: [PortableBackup(harness)])),
        ),
      );
      Future<void> tap(String label) async {
        await tester.tap(find.text(label).last);
        await tester.pumpAndSettle();
      }

      await tap('备份与迁移');
      for (final action in ['创建加密备份', '恢复到新目录']) {
        await tap(action);
        final button = find.byType(FilledButton);
        expect(tester.widget<FilledButton>(button).onPressed, isNull);
        await tap('备份目录');
        expect(tester.widget<FilledButton>(button).onPressed, isNull);
        await tap('密钥目录');
        await tester.tap(button);
        await tester.pumpAndSettle();
        expect(find.textContaining('demo'), findsOneWidget);
        await tap('关闭');
      }
      expect(harness.calls, [
        ('/backup', '/key', false),
        ('/snapshot', '/matching', true),
      ]);
    },
  );
}
