import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/session_order.dart';

/// 项目只是会话多一层身份：模型上要读得出目录与职责，侧栏上要排在随手开的对话前面。
void main() {
  CompanionSession session(
    String id, {
    String kind = 'chat',
    bool isDefault = false,
  }) => CompanionSession(id: id, title: id, kind: kind, isDefault: isDefault);

  test('a project keeps the folder and the one-line role', () {
    final parsed = CompanionSession.fromJson({
      'id': 'abc',
      'title': '打水漂小游戏',
      'kind': 'project',
      'project': {
        'root': '/Volumes/XcodeSSD/Projects/roguelike game',
        'brief': '打水漂的玩法与关卡',
      },
    });

    expect(parsed.kind, 'project');
    expect(parsed.projectRoot, '/Volumes/XcodeSSD/Projects/roguelike game');
    expect(parsed.projectBrief, '打水漂的玩法与关卡');
  });

  test('a plain conversation has no project facts', () {
    final parsed = CompanionSession.fromJson({'id': 'abc', 'title': '在吗'});

    expect(parsed.projectRoot, '');
    expect(parsed.projectBrief, '');
  });

  test('projects come after the default chat and keep their own order', () {
    final ordered = orderSessions([
      session('chat-new'),
      session('proj-1', kind: 'project'),
      session('main', isDefault: true),
      session('proj-2', kind: 'project'),
      session('chat-old'),
    ]);

    expect(ordered.map((each) => each.id), [
      'main',
      'proj-1',
      'proj-2',
      'chat-new',
      'chat-old',
    ]);
  });
}
