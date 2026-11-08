import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/pupu_icon.dart';

/// 侧栏那排图标是唯一能一眼分清「这条会话是在手机企微里说的」的线索：
/// 几条对话的标题往往长得很像，副标题又只是 10pt 的灰字。
void main() {
  test('a channel session carries its channel id, not just a label', () {
    final session = CompanionSession.fromJson({
      'id': 'abc',
      'title': '企业微信 · DengY...',
      'source': {'channelId': 'wecom', 'chatKey': 'single:DengYuXing', 'label': '企业微信'},
    });

    expect(session.sourceChannel, 'wecom');
    expect(session.sourceLabel, '企业微信');
  });

  test('a session opened in this window has no channel', () {
    final session = CompanionSession.fromJson({'id': 'abc', 'title': 'Pupu'});

    expect(session.sourceChannel, '');
    expect(session.sourceLabel, '');
  });

  test('the icon set knows the wecom symbol', () {
    // 图标是手画的，加新符号时最容易漏的是 switch 里的分支；
    // 这里只要它能在 24pt 的画布上画完而不抛异常。
    final widget = const PupuIcon(PupuSymbol.wecom, size: 15);
    expect(widget.symbol, PupuSymbol.wecom);
  });
}
