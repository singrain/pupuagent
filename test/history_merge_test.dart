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
}
