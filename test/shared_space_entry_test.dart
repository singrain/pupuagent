import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/ui/pupu_ui.dart';

class _SharedHarness extends PreviewHarness {
  _SharedHarness({this.available = true});

  @override
  Future<List<CompanionSpace>> listSpaces() async => const [];

  bool available;
  int attention = 0;

  @override
  Future<CompanionSharedSpaceStatus> sharedSpaceStatus() async =>
      CompanionSharedSpaceStatus(
        attention: attention,
        boards: available ? 1 : 0,
      );

  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async => {if (action == 'status') 'localURL': 'http://127.0.0.1:39431'};
}

void main() {
  testWidgets(
    'Shared space entry stays hidden until the user creates or joins one',
    (tester) async {
      tester.view.physicalSize = const Size(1000, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            if (call.method == 'getDisplaySettings') {
              return {
                'expanded': true,
                'shortcut': 'control',
                'longPress': true,
              };
            }
            if (call.method == 'paths') return {'roots': <String>[]};
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );

      final harness = _SharedHarness(available: false);
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(find.text('共享空间'), findsNothing);

      await tester.tap(find.byTooltip('添加空间'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('创建共享空间'), findsOneWidget);
      expect(find.text('加入共享空间'), findsOneWidget);

      // Creating or joining the first board broadcasts a new status.
      harness.available = true;
      harness.onSharedSpace?.call();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('共享空间'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'spaces sidebar hosts Shared space and the + menu opens it in app',
    (tester) async {
      tester.view.physicalSize = const Size(1000, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      final desktopCalls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            desktopCalls.add(call);
            if (call.method == 'getDisplaySettings') {
              return {
                'expanded': true,
                'shortcut': 'control',
                'longPress': true,
              };
            }
            if (call.method == 'paths') {
              return {'roots': <String>[]};
            }
            if (call.method == 'openSpaceWindow') return true;
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );

      final harness = _SharedHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      expect(find.text('共享空间'), findsOneWidget);
      expect(find.text('还没有本地空间，点 + 添加'), findsOneWidget);
      expect(find.text('共享看板'), findsNothing);

      await tester.tap(find.byTooltip('添加空间'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('打开本地空间'), findsOneWidget);
      expect(find.text('创建共享空间'), findsOneWidget);
      expect(find.text('加入共享空间'), findsOneWidget);

      await tester.tap(find.text('创建共享空间'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      expect(tester.takeException(), isNull);
      expect(find.byTooltip('空间权限'), findsNothing);
      expect(find.byTooltip('立即更新'), findsNothing);
      expect(find.byTooltip('打开所在文件夹'), findsNothing);
      final view = tester.widget<AppKitView>(find.byType(AppKitView));
      final params = view.creationParams as Map;
      expect(
        params['webURL'],
        'http://127.0.0.1:39431/boards?dialog=create&theme=system',
      );
      expect(params['title'], '共享空间');
      expect(
        desktopCalls
            .where((call) => call.method == 'setSpaceTheme')
            .last
            .arguments,
        'system',
      );

      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      await tester.tap(find.byTooltip('添加空间'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.text('加入共享空间'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(tester.takeException(), isNull);
      final joined = tester.widget<AppKitView>(find.byType(AppKitView));
      expect(
        (joined.creationParams as Map)['webURL'],
        'http://127.0.0.1:39431/boards?dialog=join&theme=system',
      );

      final detachButton = find.byKey(
        const ValueKey('space-detach-pupu-shared-space'),
      );
      expect(detachButton, findsOneWidget);
      await tester.tap(detachButton);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(
        desktopCalls.map((call) => call.method),
        contains('openSpaceWindow'),
      );
      final detach = desktopCalls.lastWhere(
        (call) => call.method == 'openSpaceWindow',
      );
      expect(
        (detach.arguments as Map)['webURL'],
        'http://127.0.0.1:39431/boards?theme=system',
      );
      expect((detach.arguments as Map)['title'], '共享空间');
      expect(find.text('这个空间在独立窗口里开着'), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Shared space URL and live event follow the client appearance', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1000, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const desktop = MethodChannel('pupu/desktop');
    final themes = <Object?>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'getDisplaySettings') {
            return {'expanded': true, 'shortcut': 'control', 'longPress': true};
          }
          if (call.method == 'paths') return {'roots': <String>[]};
          if (call.method == 'setSpaceTheme') themes.add(call.arguments);
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null),
    );

    final mode = ValueNotifier<ThemeMode>(ThemeMode.system);
    addTearDown(mode.dispose);
    final harness = _SharedHarness();
    await tester.pumpWidget(
      ValueListenableBuilder<ThemeMode>(
        valueListenable: mode,
        builder: (context, value, _) => MaterialApp(
          theme: PupuTheme.light(),
          darkTheme: PupuTheme.dark(),
          themeMode: value,
          home: PupuThemeScope(
            mode: value,
            onMode: (next) => mode.value = next,
            locale: 'system',
            onLocale: (_) {},
            child: CompanionDesktop(harness: harness),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    themes.clear();

    mode.value = ThemeMode.light;
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(themes.last, 'light');

    mode.value = ThemeMode.dark;
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(themes.last, 'dark');

    await tester.tap(find.text('共享空间'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    final view = tester.widget<AppKitView>(find.byType(AppKitView));
    expect(
      (view.creationParams as Map)['webURL'],
      'http://127.0.0.1:39431/boards?theme=dark',
    );

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Shared space sidebar dot follows mention attention events', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1000, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const desktop = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'getDisplaySettings') {
            return {'expanded': true, 'shortcut': 'control', 'longPress': true};
          }
          if (call.method == 'paths') return {'roots': <String>[]};
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null),
    );

    final harness = _SharedHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    const dot = ValueKey('space-updated-dot-pupu-shared-space');
    expect(find.byKey(dot), findsNothing);

    harness.attention = 2;
    harness.onSharedSpace?.call();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(
      find.byKey(dot),
      findsOneWidget,
      reason: 'unread mentions light the row',
    );

    harness.attention = 0;
    harness.onSharedSpace?.call();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(dot), findsNothing, reason: 'reading clears the dot');

    await tester.pumpWidget(const SizedBox());
  });
}
