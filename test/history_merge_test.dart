import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/history_merge.dart';

void main() {
  const old = CompanionMessage('assistant', '历史');
  const user = CompanionMessage('user', '继续');
  const step = CompanionMessage('assistant', '完成一步');
  test(
    'history hydration retains live messages and removes persisted overlap',
    () {
      expect(mergeChatHistory([old, user], [user, step]), [old, user, step]);
      expect(mergeChatHistory([old, user, step], [user]), [old, user, step]);
      expect(mergeChatHistory([old, user], [old, user, step]), [
        old,
        user,
        step,
      ]);
      expect(mergeChatHistory([old], [user, step]), [old, user, step]);
      expect(mergeChatHistory([], [user]), [user]);
    },
  );

  // Attachments travel another channel: the local message is inserted with text only,
  // images arrive after the turn. If text equality let the local one win, images
  // vanished for the whole turn — text+image lost, image-only fine.
  group('a message that already has images is never replaced by a text-only copy', () {
    const withImage = CompanionImageRef(index: 0, mimeType: 'image/png');

    test('the stored side keeps its images when the live side has none', () {
      const stored = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [withImage],
      );
      const live = CompanionMessage('user', '看看这张', id: 'm1');
      final merged = mergeChatHistory([stored], [live]);
      expect(merged.single.hasImages, isTrue);
      expect(merged.single.text, '看看这张');
    });

    test('both sides with images: the stored copy is authoritative', () {
      const stored = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [CompanionImageRef(index: 0, mimeType: 'image/png')],
      );
      const live = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [CompanionImageRef(index: 0, mimeType: 'image/jpeg')],
      );
      final merged = mergeChatHistory([stored], [live]);
      expect(merged.single.images.single.mimeType, 'image/png');
    });
  });

  group('adoptStoredImages', () {
    const withImage = CompanionImageRef(index: 0, mimeType: 'image/png');

    test('a live message takes the stored images when ids line up', () {
      const stored = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [withImage],
      );
      const live = CompanionMessage('user', '看看这张', id: 'm2');
      final adopted = adoptStoredImages([live], [stored]);
      // ids don't match: keep as-is.
      expect(adopted.single.id, 'm2');
      expect(adopted.single.hasImages, isFalse);
    });

    test('matched by id, the stored copy with images replaces the live one', () {
      const stored = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [withImage],
      );
      const live = CompanionMessage('user', '看看这张', id: 'm1');
      final adopted = adoptStoredImages([live], [stored]);
      expect(adopted.single.hasImages, isTrue);
    });

    test('matching is by id, never by text', () {
      // The same sentence may appear twice (queue, resend): matching by text attaches the image to the wrong one.
      const stored = CompanionMessage(
        'user',
        '收到',
        id: 'm1',
        images: [withImage],
      );
      const liveA = CompanionMessage('user', '收到', id: 'm9');
      const liveB = CompanionMessage('user', '收到', id: 'm10');
      final adopted = adoptStoredImages([liveA, liveB], [stored]);
      expect(adopted.every((m) => !m.hasImages), isTrue);
    });

    test('a stored message without images leaves the live one alone', () {
      const stored = CompanionMessage('user', '看看这张', id: 'm1');
      const live = CompanionMessage(
        'user',
        '看看这张',
        id: 'm1',
        images: [withImage],
      );
      final adopted = adoptStoredImages([live], [stored]);
      expect(adopted.single.hasImages, isTrue);
    });
  });

  group('withImages', () {
    test('keeps the text and only swaps what was asked for', () {
      const original = CompanionMessage('user', '原来的话', id: 'm1');
      final copy = original.withImages(images: const [
        CompanionImageRef(index: 0, mimeType: 'image/png'),
      ]);
      expect(copy.text, '原来的话');
      expect(copy.role, 'user');
      expect(copy.id, 'm1');
      expect(copy.hasImages, isTrue);
    });
  });

  // A freshly sent card must appear on its own: it never existed in the local stream,
  // and only images were patched before.
  group('a choice card written during the turn shows up without a reload', () {
    const choice = CompanionChoice(
      options: [
        CompanionChoiceOption(id: 'A', label: '走这条'),
        CompanionChoiceOption(id: 'B', label: '走那条'),
      ],
    );
    const card = CompanionMessage(
      'assistant',
      '选一条路',
      id: 'c1',
      choice: choice,
    );
    const asked = CompanionMessage('user', '那就让你挑', id: 'u1');
    const answer = CompanionMessage('assistant', '好，我挑 A', id: 'a1');

    test('a missing card is inserted where the stored order puts it', () {
      final adopted = adoptStoredImages([asked, answer], [
        asked,
        card,
        answer,
      ]);
      expect(adopted.map((m) => m.id), ['u1', 'c1', 'a1']);
      expect(adopted[1].choice?.options.length, 2);
    });

    test('an empty store changes nothing', () {
      final adopted = adoptStoredImages([asked, answer], []);
      expect(adopted.map((m) => m.id), ['u1', 'a1']);
    });

    test('a plain message that is only missing locally is not invented', () {
      final adopted = adoptStoredImages([asked], [
        asked,
        const CompanionMessage('assistant', '你没见过这句', id: 'x1'),
      ]);
      expect(adopted.map((m) => m.id), ['u1']);
    });

    test('a card already on screen is not duplicated', () {
      final adopted = adoptStoredImages([asked, card, answer], [
        asked,
        card,
        answer,
      ]);
      expect(adopted.map((m) => m.id), ['u1', 'c1', 'a1']);
    });

    // The just-sent local message has no id; the stored one is itself. Matching by
    // id alone would duplicate it.
    test('the optimistic copy gains its id instead of appearing twice', () {
      const typed = CompanionMessage('user', '这块有点怪');
      final adopted = adoptStoredImages([typed], [
        const CompanionMessage('user', '这块有点怪', id: 'u9'),
      ]);
      expect(adopted.length, 1);
      expect(adopted.single.id, 'u9');
      expect(adopted.single.text, '这块有点怪');
    });

    test('an untouched optimistic message keeps its place', () {
      const typed = CompanionMessage('user', '这块有点怪');
      final adopted = adoptStoredImages([typed, answer], [
        const CompanionMessage('user', '这块有点怪', id: 'u9'),
        answer,
      ]);
      expect(adopted.map((m) => m.id), ['u9', 'a1']);
    });

    // If this turn has cards to patch, the id-less local message was appended at the
    // end — below the reply.
    test('a pending local message is not pushed below what follows it', () {
      const pending = CompanionMessage('user', '刚敲进去的话');
      final adopted = adoptStoredImages(
        [asked, card, answer, pending],
        [asked, card, answer],
      );
      // Existing local ones stay in place; the unstored sentence goes where it belongs.
      expect(adopted.map((m) => m.id), ['u1', 'c1', 'a1', null]);
      expect(adopted.last.text, '刚敲进去的话');
    });

    test('a pending local message stays after an adopted card', () {
      const pending = CompanionMessage('user', '刚敲进去的话');
      final adopted = adoptStoredImages([asked, pending], [asked, card]);
      // The card is before it, it is after; must not jump before old messages or be lost.
      expect(adopted.map((m) => m.id), ['u1', 'c1', null]);
      expect(adopted.last.text, '刚敲进去的话');
    });

    // My own sent images are backend-written entries the local turn never saw:
    // by-id replacement never hits.
    test('an image Pupu sent itself appears on the next read', () {
      const sent = CompanionMessage(
        'assistant',
        '就是这张',
        id: 'i1',
        images: [CompanionImageRef(index: 0, mimeType: 'image/png')],
      );
      final adopted = adoptStoredImages([asked, answer], [asked, sent, answer]);
      expect(adopted.map((m) => m.id), ['u1', 'i1', 'a1'], reason: '要落在它写下的位置');
      expect(adopted[1].hasImages, isTrue);
      expect(adopted[1].text, '就是这张');
    });

    // User-sent images are not patched here: the local one exists already.
    test('a user image that is already on screen is not added twice', () {
      const mine = CompanionMessage('user', '看看这个', id: 'u2', images: [CompanionImageRef(index: 0, mimeType: 'image/png')]);
      final adopted = adoptStoredImages([mine], [mine]);
      expect(adopted.length, 1);
      expect(adopted.single.id, 'u2');
    });
  });

  // Returning to the window may show an old segment; the latest is missing. The bug
  // looked like self-healing because the next refresh took another path.
  test('a thread that fell behind the window shows the window, not the older part', () {
    const stale = [
      CompanionMessage('user', '早先的一句', id: 'a1'),
      CompanionMessage('assistant', '早先的回答', id: 'a2'),
    ];
    const stored = [
      CompanionMessage('user', '刚说的', id: 'z1'),
      CompanionMessage('assistant', '刚答的', id: 'z2'),
    ];
    final aligned = alignThread(stale, stored, busy: false);
    expect(aligned.map((m) => m.id).toList(), ['z1', 'z2']);
  });

  // Even with overlap, the window wins: nothing older than the window should stay.
  test('an overlap does not keep the part that slid out of the window', () {
    final stale = [
      CompanionMessage('user', '一', id: 'm1'),
      CompanionMessage('assistant', '二', id: 'm2'),
      CompanionMessage('user', '三', id: 'm3'),
    ];
    final stored = [
      CompanionMessage('assistant', '二', id: 'm2'),
      CompanionMessage('user', '三', id: 'm3'),
      CompanionMessage('assistant', '四', id: 'm4'),
    ];
    final aligned = alignThread(stale, stored, busy: false);
    expect(aligned.map((m) => m.id).toList(), ['m2', 'm3', 'm4']);
  });

  // Genuinely newer local messages (sent, not stored) must not be wiped.
  test('a message typed after the window stays on screen', () {
    final live = [
      CompanionMessage('assistant', '二', id: 'm2'),
      const CompanionMessage('user', '我刚发的一句'),
    ];
    final stored = [
      CompanionMessage('assistant', '二', id: 'm2'),
      CompanionMessage('assistant', '三', id: 'm3'),
    ];
    final aligned = alignThread(live, stored, busy: false);
    expect(aligned.map((m) => m.text).toList(), ['二', '三', '我刚发的一句']);
  });

  // When a reply lands, the local copy has no id or image; the stored one has both.
  // Keeping both gives a forever grey block + real image.
  test('the reply on screen is replaced by the stored one, not shown twice', () {
    final live = [
      CompanionMessage('user', '把图发我', id: 'u1'),
      const CompanionMessage('assistant', '给你，这是那张图'),
    ];
    final stored = [
      CompanionMessage('user', '把图发我', id: 'u1'),
      CompanionMessage(
        'assistant',
        '给你，这是那张图',
        id: 'a1',
        images: const [CompanionImageRef(index: 0, mimeType: 'image/png')],
      ),
    ];
    final aligned = alignThread(live, stored, busy: false);
    expect(aligned.length, 2);
    expect(aligned.last.id, 'a1');
    expect(aligned.last.hasImages, isTrue);
  });

  // Last turn errored (id == null local bubble, never stored): next turn has new
  // messages stored; it must not be re-floated below the newest reply each turn.
  test('an unpersisted error bubble from an earlier turn is not dragged below newer settled turns', () {
    final live = [
      const CompanionMessage('user', 'ok，重启过了', id: 'u1'),
      const CompanionMessage('assistant', '这次模型没有返回有效内容，请重试。'),
      const CompanionMessage('user', '这又是啥原因导致的'),
      const CompanionMessage('assistant', '原因找到了，是个乌龙。'),
    ];
    final stored = [
      const CompanionMessage('user', 'ok，重启过了', id: 'u1'),
      const CompanionMessage('user', '这又是啥原因导致的', id: 'u2'),
      const CompanionMessage('assistant', '原因找到了，是个乌龙。', id: 'a2'),
    ];
    final aligned = alignThread(live, stored, busy: false);
    expect(aligned.map((m) => m.id).toList(), ['u1', 'u2', 'a2']);
    expect(aligned.last.text, '原因找到了，是个乌龙。');
  });
}
