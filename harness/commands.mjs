import { randomUUID } from 'node:crypto';
import { Type } from '@earendil-works/pi-ai';

export class CommandAccess {
  constructor(files, host) { this.files = files; this.host = host; }
  tools() {
    if (!this.files.roots.length) return [];
    return [{ name: 'run_command', label: '运行项目命令',
      description: '在授权项目目录运行 shell 命令，按用户设置逐次确认，或对用户已选择始终允许的文件夹直接执行。PATH 自带 dart，DART_SDK 指向应用内 SDK；Dart 源码可直接分析、测试和编译，缓存留在项目 .pupu-runtime。Flutter 的 Xcode 打包可能受系统沙箱限制，必须如实报告。可运行测试、编译、git status/diff/add/commit/push；push 必须是用户明确要求的目标，不可擅自强推。cwd 不是隔离边界，命令继承 macOS 应用沙箱和全部已授权目录。不得尝试提权或绕过权限。不要在命令中放入密钥。输出上限64KB，最长10分钟，可停止。',
      parameters: Type.Object({ command: Type.String({ minLength: 1, maxLength: 8000 }), cwd: Type.String(), reason: Type.String({ minLength: 1, maxLength: 300 }), timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })) }),
      execute: async (_id, args, signal) => {
        if (signal?.aborted) throw new Error('命令已取消。');
        const cwd = await this.files.guard(args.cwd, true);
        if (!(await this.files.stats(cwd)).isDirectory()) throw new Error('工作目录必须是已授权文件夹。');
        const commandId = randomUUID();
        const cancel = () => { void this.host('cancelCommand', { commandId }).catch(() => {}); };
        signal?.addEventListener('abort', cancel, { once: true });
        try {
          const result = await this.host('runCommand', { ...args, cwd, commandId });
          if (signal?.aborted) throw new Error('命令已取消。');
          return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
        } finally { signal?.removeEventListener('abort', cancel); }
      } }];
  }
}
