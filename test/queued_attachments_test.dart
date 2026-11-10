import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/queued_attachments.dart';

CompanionAttachmentDraft _image(String id, String name) =>
    CompanionAttachmentDraft(
      id: id,
      name: name,
      mime: 'image/png',
      bytesBase64: 'AAAA',
    );

void main() {
  test('returning a queue to the composer keeps the attachments', () {
    final image = _image('att-1', 'screenshot.png');
    final stage = <CompanionAttachmentDraft>[];

    final restored = restoreQueuedAttachments([image], into: stage);
    stage.addAll(restored);

    expect(stage.map((draft) => draft.id), ['att-1'], reason: '排队的图回到输入框');
    expect(stage.single.name, 'screenshot.png');
  });

  test('a restored attachment is ready to send again', () {
    final image = _image('att-1', 'screenshot.png')
      ..status = 'failed'
      ..reason = '连接中断';

    final stage = restoreQueuedAttachments([image], into: const []);

    expect(stage.single.status, 'pending', reason: '它没发出去过，重新等发送');
    expect(stage.single.reason, isNull, reason: '上一次失败的理由不再成立');
  });

  test('the same draft is never staged twice', () {
    final image = _image('att-1', 'screenshot.png');
    final already = <CompanionAttachmentDraft>[image];

    final restored = restoreQueuedAttachments([image], into: already);

    expect(restored, isEmpty, reason: '已经在上面的那张图不该再挂一次');
    expect(already, hasLength(1));
  });

  test('each queued message contributes its own attachments', () {
    final first = _image('att-1', 'a.png');
    final second = _image('att-2', 'b.png');
    final pending = _image('att-3', 'still-typed.png');
    final stage = <CompanionAttachmentDraft>[pending];

    final restored = restoreQueuedAttachments(
      [first, second],
      into: stage,
    );
    stage.addAll(restored);

    expect(stage.map((draft) => draft.id), ['att-3', 'att-1', 'att-2'],
        reason: '输入框里原有的排在前面，退回的按排队顺序跟在后面');
  });
}
