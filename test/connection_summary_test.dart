import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// 侧栏那行要如实报当前连了哪些渠道：只列真的连上的，一个都没连就说未连接。
class SummaryHarness extends PreviewHarness {
  SummaryHarness({
    this.wecomOnline = false,
    this.weixinOnline = false,
    this.remoteOn = false,
  });

  final bool wecomOnline;
  final bool weixinOnline;
  final bool remoteOn;

  @override
  Future<Map<String, dynamic>> channelState() async => {
    'channels': [
      if (weixinOnline)
        {'channelId': 'weixin', 'configured': true, 'status': 'online'},
      {
        'channelId': 'wecom',
        'configured': wecomOnline,
        'status': wecomOnline ? 'online' : 'disabled',
      },
    ],
  };

  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async => {'enabled': remoteOn};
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

  Future<void> openWide(WidgetTester tester, SummaryHarness harness) async {
    tester.view.physicalSize = const Size(1180, 820);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(PupuApp(harness: harness));
    // 先在桌面上点开紧凑卡，再从卡里展开成大窗。
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  testWidgets('the sidebar says which channels are connected', (tester) async {
    final harness = SummaryHarness(wecomOnline: true, remoteOn: true);
    await openWide(tester, harness);
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.text('随身连接'), findsOneWidget);
    // 侧栏用「网页」而不是「手机」：同一个地址 iPad 和笔电也连得上。
    expect(find.text('企业微信 · 网页'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Weixin and WeCom stay separate', (tester) async {
    await openWide(
      tester,
      SummaryHarness(wecomOnline: true, weixinOnline: true),
    );
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('微信 · 企业微信'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('nothing connected reads as not connected', (tester) async {
    final harness = SummaryHarness();
    await openWide(tester, harness);
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.text('随身连接'), findsOneWidget);
    expect(find.text('未连接'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
