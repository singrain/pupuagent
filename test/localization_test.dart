import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/l10n/pupu_localizations.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/pupu_settings.dart';

class _LocalizedActionHarness extends PreviewHarness {
  final received = <String>[];
  @override
  List<String> get suggestions => ['跳一下'];
  @override
  Future<CompanionReply> respond(String message) async {
    received.add(message);
    return const CompanionReply('PUBLIC_RESULT', PupuMood.idle);
  }
}

void main() {
  tearDown(() {
    PupuL10n.locale = 'zh-Hans';
    PupuL10n.messages = {};
  });

  test(
    'locale resolution handles scripts, regions and unsupported languages',
    () {
      for (final entry in {
        'zh_CN': 'zh-Hans',
        'zh-Hans-HK': 'zh-Hans',
        'zh-Hant-CN': 'zh-Hant',
        'zh-Hans-SG': 'zh-Hans',
        'zh-TW': 'zh-Hant',
        'zh-HK': 'zh-Hant',
        'zh-MO': 'zh-Hant',
        'zh-Hant': 'zh-Hant',
        'en-GB': 'en',
        'es-MX': 'es',
        'pt-BR': 'pt',
        'pt-PT': 'pt',
        'ja-JP': 'ja',
        'ko-KR': 'ko',
        'fr-FR': 'en',
        '': 'en',
      }.entries) {
        expect(PupuL10n.resolve(entry.key), entry.value);
      }
    },
  );

  for (final locale in PupuL10n.supported) {
    testWidgets(
      '$locale settings fit a phone-width window and preserve action IDs',
      (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(340, 820);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        await tester.runAsync(PupuL10n.initialize);
        PupuL10n.locale = locale;
        final actions = <String>[];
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
                onAction: actions.add,
                onKeyboardSettings: () {},
                folders: const ['/fixture/project'],
                foldersBusy: false,
                foldersError: null,
                onReloadFolders: () {},
                onAddFolders: () {},
                onRemoveFolder: (_) {},
              ),
            ),
          ),
        );
        expect(find.text(tr('设置')), findsOneWidget);
        expect(PupuL10n.isSetupControl(tr('取消设置')), isTrue);
        expect(PupuL10n.isSetupControl('sk-PUBLIC_FIXTURE_KEY'), isFalse);
        await tester.ensureVisible(find.text(tr('设置模型')));
        await tester.pump();
        await tester.tap(find.text(tr('设置模型')));
        expect(actions, ['设置模型']);
        await tester.drag(
          find.byType(SingleChildScrollView).first,
          const Offset(0, -1000),
        );
        await tester.pump();
        expect(tester.takeException(), isNull);
        // Formatting must never recursively translate inserted user-owned content.
        expect(
          tr('你：{0}', ['设置 {1} /fixture/你好.dart']),
          contains('设置 {1} /fixture/你好.dart'),
        );
      },
    );
  }

  testWidgets(
    'a system language change preserves the open chat and its draft',
    (tester) async {
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (_) async => null);
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.runAsync(PupuL10n.initialize);
      PupuL10n.locale = 'zh-Hans';
      await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 220));
      await tester.enterText(find.byType(TextField), 'Untouched 草稿');
      // Deliver a concrete locale through the observer rather than re-creating the app.
      tester.binding.platformDispatcher.localesTestValue = [
        const ui.Locale('ja'),
      ];
      addTearDown(tester.binding.platformDispatcher.clearLocalesTestValue);
      await tester.pump();
      expect(PupuL10n.locale, 'ja');
      expect(find.byType(TextField), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        'Untouched 草稿',
      );
      expect(find.byTooltip('送信'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'translated quick actions preserve wire IDs, and typed text is never translated',
    (tester) async {
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (_) async => null);
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.runAsync(PupuL10n.initialize);
      PupuL10n.locale = 'en';
      final harness = _LocalizedActionHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 220));
      await tester.tap(find.text('Jump'));
      await tester.pump();
      expect(harness.received, ['跳一下']);
      expect(find.text('You: Jump'), findsOneWidget);
      await tester.enterText(find.byType(TextField), '设置');
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();
      expect(harness.received, ['跳一下', '设置']);
      expect(find.text('You: 设置'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
