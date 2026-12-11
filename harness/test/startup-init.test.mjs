import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/// 启动瞬间就发 init，必须有人回答。
///
/// 曾经出过的事故：读 stdin 的那一行排在异步初始化之前，于是窗口期里到达的请求
/// 照样被读走、交给还没就绪的处理函数，被末尾的 `if (!ready) return;` 静默吞掉。
/// 前端等不到回应，界面就一直是「正在准备好和你聊天」，最后超时。
///
/// 这类问题不会报错、不会写日志，只是那一条请求凭空消失。所以测试要卡的是
/// 「一问必须有一答」，而不是「回答得快」。
test('a request written before startup finishes still gets answered', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-startup-init-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], {
    stdio: ['pipe', 'pipe', 'pipe'],
    // 把启动拉长到能看见窗口的程度。空数据目录几毫秒就绪，
    // 不拉长的话这条测试对时序回归永远无感（测过了，是假绿）。
    env: { ...process.env, PUPU_REMOTE_PORT: '0', PUPU_STARTUP_DELAY_MS: '800' },
  });
  t.after(async () => {
    child.kill();
    await new Promise(resolve => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
    await rm(root, { recursive: true, force: true });
  });

  // 先把请求写进去，再去看输出。顺序反过来就测不到「早期请求」这件事了。
  const id = 1;
  child.stdin.write(JSON.stringify({ id, method: 'init', roots: [], apiKey: '' }) + '\n');

  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });

  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`init 没有回应：${stderr.slice(-400)}`)),
      20000,
    );
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += chunk;
      for (const line of buffer.split('\n').slice(0, -1)) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.id === id && (event.result || event.error)) {
          clearTimeout(timer);
          resolve(event);
        }
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`server 提前退出（${code}）：${stderr.slice(-400)}`));
    });
  });

  assert.ok(answer.result, `init 应当成功，实际：${JSON.stringify(answer.error)}`);
});
