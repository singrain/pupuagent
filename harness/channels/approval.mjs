/// Chat channels have no dialogs; confirmation is a reply. Only commands here —
/// file access is already governed by folder grants.
/// Option order is fixed because answers are indexes.
export const commandOptions = outside => outside
  ? ['允许这一次', '拒绝']
  : ['允许这一次', '始终允许这个文件夹', '拒绝'];

export function commandQuestion(args) {
  const outside = args?.execution === 'host';
  return { outside,
    title: outside ? '要在沙箱外运行这条命令吗？' : '要运行这条命令吗？',
    detail: `命令：\n${args?.command || ''}\n\n工作目录：${args?.cwd || ''}\n目的：${args?.reason || ''}`,
    options: commandOptions(outside) };
}

/// Args for the native layer. Approved carries `_channelApproved` so native doesn't pop
/// a dialog nobody would click.
/// `isTrusted` asks native whether the folder is already always-allowed;
/// sandbox-external commands are never trusted.
export async function approveCommand({ ask }, args, runDirect, isTrusted = async () => false) {
  if (args?.execution !== 'host' && await isTrusted(args)) return runDirect('runCommand', args);
  const { outside, title, detail, options } = commandQuestion(args);
  const choice = await ask({ title, detail, options });
  if (choice < 0) throw new Error('没有在聊天里收到确认，已按拒绝处理，命令没有执行。');
  if (choice >= options.length - 1) throw new Error('用户拒绝了这条命令，没有执行。');
  return runDirect('runCommand', { ...args, _channelApproved: true, _channelTrust: choice === 1 && !outside });
}
