/// Helper: the me sent out to do one concrete thing.
///
/// Runtime-free parts only: tool whitelist, the task wording, what to say when it
/// fails, the status pushed to the UI. The actual run lives in pi-engine (reuse the think sessions).

/// Tools a helper may use: read-only.
///
/// Whitelist, not blacklist: a new tool is out by default, so safety needs no memory.
/// run_command is excluded: it can be read-only (git log) but the name cannot tell —
/// work needing commands belongs in the main chat.
export const HELPER_TOOLS = [
  'file_read', 'file_ls', 'file_search',
  'web_read', 'web_search', 'weather_query',
  'current_time', 'search_memory', 'read_memory', 'capability_help',
];

/// Max helpers per call: they run concurrently and each summary needs to stay short.
export const MAX_HELPERS = 10;

/// Max dispatches per turn.
///
/// A per-call limit stops ten at once but not one every few minutes — splitting every
/// small thing out is slower and dearer. Over the limit, work stays in the main chat.
export const MAX_HELPER_ROUNDS = 2;

/// Time cap for a helper: it may run longer than a normal turn, but it must end.
export const HELPER_TIMEOUT_MS = 5 * 60 * 1000;

/// How long the main turn's watchdog waits while one tool is executing.
///
/// spawn_helper runs longer than an ordinary tool; using the generic 90 s
/// budget aborted healthy main turns while a helper was still reading, and the
/// user saw a false "model response timed out" after every helper round.
export function toolBudgetMs(toolName) {
  // The channel can wait five minutes for consent after fetching a Skill preview.
  if (toolName === 'extension_manage') return 390000;
  if (toolName === 'run_command') return 300000;
  if (toolName === 'spawn_helper') return HELPER_TIMEOUT_MS + 60000;
  return 90000;
}

/// The words handed to a helper.
///
/// Not "you are an expert" — Claude Code learned that adds nothing. What helps is the
/// boundary (read-only), the bar (evidence), the ban (say not found rather than invent).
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

/// What the main chat should say when a helper did not finish.
///
/// A reported Claude Code pit: the parent only got "Agent failed", then resent blindly
/// or confidently explained where it got to. Both are invention. Here: say how far it
/// got, what it saw, why it stopped — and what is unknown.
export function helperDiagnosis({ reason, toolCalls = [], lastText = '' }) {
  const parts = [];
  if (reason) parts.push(String(reason));
  const seen = toolCalls.filter(Boolean).slice(-5);
  if (seen.length) parts.push(`看过的：${seen.join('、')}`);
  const tail = String(lastText || '').trim();
  if (tail) parts.push(`最后停在：${tail.slice(0, 160)}`);
  return parts.join('；') || '什么都没看到就停了';
}

/// One-line status pushed to the UI.
///
/// The user wants "how many and what they are doing", not logs: count and tasks,
/// merged into one line when there are several.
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
