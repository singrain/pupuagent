import { randomUUID } from 'node:crypto';
import { Type } from '@earendil-works/pi-ai';

export class CommandAccess {
  constructor(files, host) { this.files = files; this.host = host; }
  tools() {
    if (!this.files.roots.length) return [];
    return [{ name: 'run_command', label: '运行项目命令',
      description: '在授权项目目录运行 shell 命令，按用户设置逐次确认，或对用户已选择始终允许的文件夹直接执行。应用不内置 Dart SDK。优先使用项目 .dev/flutter/bin、.fvm/flutter_sdk/bin 或系统 PATH 已安装且获授权的工具链；不可用时报告缺少工具或系统拒绝，不自动下载或重签名。编辑 Dart 文本不需要 SDK；命令缓存留在项目 .pupu-runtime。命令由独立 Seatbelt 执行沙箱限制；失败时必须如实报告，不会自动无沙箱重试。可运行测试、编译、git status/diff/add/commit/push；push 必须是用户明确要求的目标，不可擅自强推。命令可读取普通文件及联网，只能写入已授权目录；凭据目录和 Pupu 数据禁止读取。cwd 不是唯一授权范围，所有当前授权目录均可写。不得尝试提权或绕过权限。不要在命令中放入密钥。输出上限64KB，最长10分钟，可停止。',
      usage: {
        "when": "需要测试、编译、终端命令或用户明确要求的Git操作。源码读写优先file_*。",
        "workflow": [
          "核对cwd是当前授权项目，确认本机工具链是否存在。",
          "提交明确命令、cwd、reason；按现有本机确认/文件夹信任执行。",
          "根据exitCode和实际输出判断结果，取消或不确定时不要改写重跑。"
        ],
        "examples": [
          {
            "purpose": "运行用户要求的项目检查（路径占位须替换）",
            "arguments": {
              "command": "git status --short",
              "cwd": "<已授权项目绝对路径>",
              "reason": "核对用户指定项目的工作区状态"
            }
          }
        ]
      },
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
