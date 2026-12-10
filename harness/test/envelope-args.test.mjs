import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/// 请求信封长这样：`{ ...args, id: 序号, method, locale }`。
///
/// 所以业务参数一旦叫 `id`，就会被请求序号无声覆盖，服务端拿到的是一个数字。
/// 空间那批操作（改名、移除、置顶、记录打开时间）就是这么一起失效的：
/// 每个都返回 NOT_FOUND，界面只能说"没成功"，看不出是参数根本没送到。
///
/// 这条测试扫源码，不允许任何 `_request` 调用把参数命名成 `id`。
test('请求参数里不能叫 id，会被信封的请求序号覆盖', async () => {
  const source = await readFile(join(root, 'lib/agent/pi_harness.dart'), 'utf8');
  const lines = source.split('\n');
  const offenders = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.includes('_request(')) continue;
    if (!/\{\s*'id'\s*:/.test(line)) continue;
    offenders.push(`${index + 1}: ${line.trim()}`);
  }
  assert.deepEqual(offenders, [], `这些请求把业务参数命名成了 id：\n${offenders.join('\n')}`);
});

test('空间请求用 spaceId，服务端也从 spaceId 读', async () => {
  const dart = await readFile(join(root, 'lib/agent/pi_harness.dart'), 'utf8');
  const server = await readFile(join(root, 'harness/server.mjs'), 'utf8');
  for (const method of ['rename_space', 'remove_space', 'touch_space', 'pin_space']) {
    assert.ok(
      new RegExp(`_request\\('${method}', \\{\\s*'spaceId'`).test(dart),
      `${method} 的 Dart 侧应该传 spaceId`,
    );
    assert.ok(
      new RegExp(`request\\.method === '${method}'\\)[^\\n]*request\\.spaceId`).test(server),
      `${method} 的服务端应该读 spaceId`,
    );
  }
});
