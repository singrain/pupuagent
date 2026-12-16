import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class FolderHarness extends PreviewHarness {
  List<String> roots = ['/qa/one', '/qa/two'];
  bool failRemove = false;
  Completer<List<String>?>? adding;
  int additions = 0;
  @override
  Future<List<String>> listFolders() async => List.of(roots);
  @override
  Future<List<String>?> addFolders() async {
    additions++;
    if (adding != null) return adding!.future;
    roots = [...roots, '/qa/three'];
    return List.of(roots);
  }

  @override
  Future<List<String>> removeFolder(String path) async {
    roots = roots.where((root) => root != path).toList();
    if (failRemove) throw StateError('sync failed after native removal');
    return List.of(roots);
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });
  Future<void> open(WidgetTester tester, FolderHarness harness) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    // Permissions & data collapsed by default: expand first.
    await tester.ensureVisible(find.text('权限与数据'));
    await tester.pump();
    await tester.tap(find.text('权限与数据'));
    await tester.pump();
    await tester.ensureVisible(find.text('已授权文件夹'));
  }

  testWidgets(
    'settings list, add and remove individual grants without leaving settings',
    (tester) async {
      final harness = FolderHarness();
      await open(tester, harness);
      expect(find.text('/qa/one'), findsOneWidget);
      expect(find.text('/qa/two'), findsOneWidget);
      await tester.ensureVisible(find.text('添加'));
      await tester.tap(find.text('添加'));
      await tester.pump();
      expect(find.text('/qa/three'), findsOneWidget);
      await tester.ensureVisible(find.byTooltip('移除授权：/qa/two'));
      await tester.tap(find.byTooltip('移除授权：/qa/two'));
      await tester.pump();
      expect(find.text('/qa/two'), findsNothing);
      expect(harness.roots, ['/qa/one', '/qa/three']);
      expect(find.text('设置'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'cancelled picker preserves grants and prevents duplicate operations while waiting',
    (tester) async {
      final harness = FolderHarness()..adding = Completer<List<String>?>();
      await open(tester, harness);
      await tester.ensureVisible(find.text('添加'));
      await tester.tap(find.text('添加'));
      await tester.pump();
      await tester.tap(find.text('添加'));
      await tester.pump();
      expect(harness.additions, 1);
      harness.adding!.complete(null);
      await tester.pump();
      expect(find.text('/qa/one'), findsOneWidget);
      expect(harness.roots, ['/qa/one', '/qa/two']);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('failed harness sync refreshes actual grants and empty state', (
    tester,
  ) async {
    final harness = FolderHarness()
      ..roots = ['/qa/one']
      ..failRemove = true;
    await open(tester, harness);
    await tester.ensureVisible(find.byTooltip('移除授权：/qa/one'));
    await tester.tap(find.byTooltip('移除授权：/qa/one'));
    await tester.pump();
    expect(find.text('/qa/one'), findsNothing);
    expect(find.textContaining('授权更新未完成'), findsOneWidget);
    harness.failRemove = false;
    await tester.ensureVisible(find.text('重试'));
    await tester.tap(find.text('重试'));
    await tester.pump();
    expect(find.text('还没有授权文件夹'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('revoking always-allow commands keeps the folder grant', (
    tester,
  ) async {
    const data = MethodChannel('pupu/data');
    var trusted = <String>['/qa/one'];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(data, (call) async {
          if (call.method == 'getCommandTrustedFolders') {
            return List.of(trusted);
          }
          if (call.method == 'revokeCommandTrust') {
            trusted.remove(call.arguments);
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(data, null),
    );
    final harness = FolderHarness();
    await open(tester, harness);
    await tester.pump();
    await tester.ensureVisible(find.text('撤销'));
    await tester.tap(find.text('撤销'));
    await tester.pump();
    await tester.pump();
    expect(trusted, isEmpty);
    expect(harness.roots, ['/qa/one', '/qa/two']);
    expect(find.text('沙箱内命令尚未设置始终允许'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('advanced settings stay folded until asked', (tester) async {
    final harness = FolderHarness();
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    final fold = find.text('权限与数据');
    await tester.ensureVisible(fold);
    await tester.pump();
    // Collapsed shows only a summary; the actual settings are below.
    expect(find.text('文件夹、命令权限、项目、附件'), findsOneWidget);
    expect(find.text('已授权文件夹'), findsNothing);

    await tester.tap(fold);
    await tester.pump();
    await tester.ensureVisible(find.text('已授权文件夹'));
    await tester.pump();
    expect(find.text('已授权文件夹'), findsOneWidget);
    expect(find.text('文件夹、命令权限、项目、附件'), findsNothing);

    await tester.ensureVisible(fold);
    await tester.pump();
    await tester.tap(fold);
    await tester.pump();
    expect(find.text('已授权文件夹'), findsNothing);
    expect(find.text('文件夹、命令权限、项目、附件'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
