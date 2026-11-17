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

  // 附件走的是另一条通道。本地那条用户消息是先插进消息流的，插的时候只知道文字，
  // 图要等这一轮结束、后端落盘之后才拿得到。如果合并时按文字判定相等就让本地版胜出，
  // 这一整轮图片就在流里消失了——表现就是「图 + 文字」发完看不到图，纯图消息却正常。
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
      // ids 对不上，原样保留。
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
      // 同一句话可能出现两次（排队、重发）。按文字对会把图挂到错的那一条上。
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

  // 刚发出去的卡片必须自己出现。在它落盘的那一刻，本地这条消息流从头到尾
  // 都没见过它，以前只补图，于是要切走再切回来才看得到。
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

    // 本地那条刚发出的消息还没有 id，存储里那条就是它本人。只按 id 判重的话，
    // 屏幕上同一句话会出现两次。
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

    // 问题：只要这一轮有卡片要补，最后还是会把「本地没有 id 的消息」无条件
    // 追加到末尾。刚发出的那句于是跑到回复下面去了——用户看到的就是
    // 「我发的话还在你的回复之下」。
    test('a pending local message is not pushed below what follows it', () {
      const pending = CompanionMessage('user', '刚敲进去的话');
      final adopted = adoptStoredImages(
        [asked, card, answer, pending],
        [asked, card, answer],
      );
      // 本地已经有的都在原位；没落盘的那句接在它该在的位置（末尾之前也没别的）。
      expect(adopted.map((m) => m.id), ['u1', 'c1', 'a1', null]);
      expect(adopted.last.text, '刚敲进去的话');
    });

    test('a pending local message stays after an adopted card', () {
      const pending = CompanionMessage('user', '刚敲进去的话');
      final adopted = adoptStoredImages([asked, pending], [asked, card]);
      // 卡在它前面，它在后面；不能被拖到旧消息之前，也不能丢。
      expect(adopted.map((m) => m.id), ['u1', 'c1', null]);
      expect(adopted.last.text, '刚敲进去的话');
    });

    // 我自己发出去的图也是后端写下的一条，本地那一轮从未见过它：
    // 只按 id 替换永远命中不了，于是图写进去了、屏幕上什么都没有。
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

    // 用户自己发的图不在这一支补：那条本地就有，再补一次就是同一张图两句。
    test('a user image that is already on screen is not added twice', () {
      const mine = CompanionMessage('user', '看看这个', id: 'u2', images: [CompanionImageRef(index: 0, mimeType: 'image/png')]);
      final adopted = adoptStoredImages([mine], [mine]);
      expect(adopted.length, 1);
      expect(adopted.single.id, 'u2');
    });
  });

  // 切回窗口时，屏幕上可能是很久以前那段；最新的整段不在。这个 bug 看起来像
  // 「自己过一会儿好了」，因为下一次刷新碰巧走了另一条路。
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

  // 有重叠也要以窗口为准：窗口整体往后挪了，屏幕上不该留着窗口之前的那几百条。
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

  // 本地真的更新的那几条（刚发出去还没落盘）不能被窗口刷掉。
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

  // 回复刚上屏时，本地那份没有 id、也不带图；后端落盘后就多了一条带图的同文消息。
  // 两份都留着，就是“一块永远不动的灰块 + 一份真图”，只有切会话重读才会消失。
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

  // 上一轮报了错（如「这次模型没有返回有效内容，请重试。」），报错气泡只存在本地（id == null），
  // 不会写进会话文件。到了下一轮，新发的话和新的回复落盘了，但本地列表里那条报错还夹在中间；
  // 不能把它当成「还没落盘的尾部草稿」重新拎到最新回复的下面，否则往后每一轮它都粘在最底下。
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
