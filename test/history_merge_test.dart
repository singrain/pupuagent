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
}
