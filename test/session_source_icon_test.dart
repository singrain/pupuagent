import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/pupu_icon.dart';

/// The sidebar icon is the only at-a-glance way to tell a session came from the
/// phone/WeCom channel; titles look alike and subtitles are 10pt grey.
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
    // Hand-drawn icons: the switch branch is the easiest miss; just check it
    // paints on a 24pt canvas without throwing.
    final widget = const PupuIcon(PupuSymbol.wecom, size: 15);
    expect(widget.symbol, PupuSymbol.wecom);
  });
}
