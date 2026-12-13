/// 分身：我分出去做一件具体事情的那个自己。
///
/// 这里只放不依赖运行时的部分——工具白名单、交待任务的说法、失败时该说清楚什么、
/// 推给界面的状态。真正跑一轮的地方在 pi-engine 里，复用三思那套独立会话。

/// 分身能用的工具：只能看，不能改。
///
/// 白名单而不是黑名单：新加一个工具时默认它进不来，这样「分身不会误伤」这件事
/// 就不依赖每次记得去排除。run_command 也不在里面——它可以用 git log 这类只读命令，
/// 但没法从工具名上分辨，所以干脆不给；需要跑命令的活本来就该在主对话里做。
export const HELPER_TOOLS = [
  'file_read', 'file_ls', 'file_search',
  'web_read', 'web_search', 'weather_query',
  'current_time', 'search_memory', 'read_memory', 'capability_help',
];

/// 一次最多派几个。再多的话，回来的摘要会把主对话又灌满，等于白分。
export const MAX_HELPERS = 3;

/// 一轮里最多派几次。
///
/// 单个上限只能拦住「一次派十个」，拦不住「每隔一会儿就派一个」——那会变成
/// 把每件小事都拆出去，反而更慢更贵。超过就只能在主对话里做。
export const MAX_HELPER_ROUNDS = 2;

/// 分身干活的时间上限。它跑得比主对话久一点没关系，但得有尽头。
export const HELPER_TIMEOUT_MS = 5 * 60 * 1000;

/// 交待给分身的话。
///
/// 不写「你是专家」——Claude Code 的经验是这种说法没有任何用，模型本来就会。
/// 有用的是三件事：边界（只读）、要求（带证据）、禁区（不知道就说不知道）。
export function helperPrompt({ task, expect, limit = 1200 }) {
  const lines = [
    '你在替我做一件具体的活。做完只给结论，不要复述过程。',
    '',
    `任务：${task}`,
  ];
  if (expect) lines.push('', `我要的是：${expect}`);
  lines.push(
    '',
    '规矩：',
    '- 只能看：读文件、列目录、搜索、读网页。不能改文件、不能执行命令、不能问用户。',
    '- 结论要带证据：文件与行号、或网页地址。没有证据的话不要写。',
    '- 没找到就说没找到。读不懂、跑不通、超时，都直接说，不要编。',
    `- 最多 ${limit} 字，能少就少。要的是结论，不是过程：别把查过什么、怎么查的、数据哪来的全写上来。`,
    '- 数字、结果只写一份。同一件事说两遍等于没说。',
  );
  return lines.join('\n');
}

/// 分身没跑完时，主对话该怎么交代。
///
/// Claude Code 有个被用户报出来的坑：父级只收到一句「Agent failed」，
/// 于是要么盲目重发、要么自信地说「它失败了但据我所知……」。两种都是编。
/// 这里的原则是：做到哪、看到什么、为什么停，能说多少说多少，剩下的就说不知道。
export function helperDiagnosis({ reason, toolCalls = [], lastText = '' }) {
  const parts = [];
  if (reason) parts.push(String(reason));
  const seen = toolCalls.filter(Boolean).slice(-5);
  if (seen.length) parts.push(`看过的：${seen.join('、')}`);
  const tail = String(lastText || '').trim();
  if (tail) parts.push(`最后停在：${tail.slice(0, 160)}`);
  return parts.join('；') || '什么都没看到就停了';
}

/// 推给界面的一行状态。
///
/// 用户要的是「派出去几个、在干什么」，不是一堆日志。所以这里只有两件事：
/// 有几个、各自在做什么。多个时合并成一句，不要刷屏。
export function helperStatus(running) {
  const list = Array.isArray(running) ? running.filter(Boolean) : [];
  if (!list.length) return null;
  const tasks = list.map(item => String(item.task || '').trim().slice(0, 24)).filter(Boolean);
  if (!tasks.length) return { count: list.length, text: `分身 ${list.length} 个` };
  const text = tasks.length === 1
    ? `分身 ${list.length} 个 · 正在${tasks[0]}`
    : `分身 ${list.length} 个 · ${tasks.join('、')}`;
  return { count: list.length, text };
}
