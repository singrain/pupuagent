/// 聊天渠道里没有弹窗可以点，确认只能靠回一句话。这里只处理命令这一项：
/// 文件读写本来就被文件夹授权管着，不需要在聊天里再问一遍。
/// 选项顺序固定，因为解析回来的就是下标。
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

/// 返回要交给原生层的参数。批准时带 `_channelApproved`，原生层据此不再弹窗：
/// 否则弹窗没人点，命令会一直挂到超时，用户以为批了、其实没执行。
/// `isTrusted` 先问原生这个文件夹是否已经“始终允许”：已经允许过的就不该再在聊天里问一遍，
/// 否则选的“始终允许”等于没生效。沙箱外命令永远不算已信任。
export async function approveCommand({ ask }, args, runDirect, isTrusted = async () => false) {
  if (args?.execution !== 'host' && await isTrusted(args)) return runDirect('runCommand', args);
  const { outside, title, detail, options } = commandQuestion(args);
  const choice = await ask({ title, detail, options });
  if (choice < 0) throw new Error('没有在聊天里收到确认，已按拒绝处理，命令没有执行。');
  if (choice >= options.length - 1) throw new Error('用户拒绝了这条命令，没有执行。');
  return runDirect('runCommand', { ...args, _channelApproved: true, _channelTrust: choice === 1 && !outside });
}
