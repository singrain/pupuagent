/// Completion check: have an **independent, uninformed** model look at whether the job is really done.
///
/// Why: the right to say "done" has always sat with the one who did the work — I wrote
/// the list, ticked the boxes, decided a failing test was pre-existing. That checks
/// nothing: its only criterion is my confidence.
///
/// Three rules that must not move (borrowed from Claude Code, learned the hard way):
///
/// 1. **The judge cannot change anything.** With write access it would "just fix" things and blur who changed what.
/// 2. **Four inputs only**: the original request, the plan, my claimed result, the real
///    tool output. The full conversation is too long and leads it along my thinking.
/// 3. **The prompt must be adversarial.** Two models from one family are polite by
///    default: asked "did I finish?", the answer is likely yes. Invert: pass only if nothing is missing.
///
/// And a floor rule: **evidence must be really observed**. The judge sees tool output
/// recorded by the engine, not a summary written afterwards — that can be picked and invented.

const MAX_TOTAL_EVIDENCE = 12000;
const MAX_ENTRIES = 40;

const truncate = (text, limit) =>
  text.length > limit ? `${text.slice(0, limit)}\n…（已截断）` : text;

/// Squeeze the tool log into a shape the judge can read.
///
/// Not everything: one command run ten times gives ten outputs and buries the real
/// failure. Keep **failures** first, then the last few — usually the proof of completion.
export function condenseEvidence(log) {
  if (!Array.isArray(log) || !log.length) return '(没有任何工具执行记录)';

  const failed = log.filter(entry => !entry.ok);
  const passed = log.filter(entry => entry.ok);
  const keep = [...failed, ...passed.slice(-8)].slice(-MAX_ENTRIES);

  const parts = keep.map(entry => {
    const head = `${entry.ok ? '✔' : '✘'} ${entry.tool}`;
    return `${head}\n${truncate(entry.output || '(无输出)', 2500)}`;
  });

  const joined = parts.join('\n\n---\n\n');
  return joined.length > MAX_TOTAL_EVIDENCE
    ? `${joined.slice(0, MAX_TOTAL_EVIDENCE)}\n…（证据过长，已截断）`
    : joined;
}

export function reviewPrompt({ request, plan, claim, evidence }) {
  const steps = Array.isArray(plan?.steps) && plan.steps.length
    ? plan.steps.map((step, i) => `${i + 1}. [${step.status}] ${step.step}`).join('\n')
    : '(没有列清单)';

  return [
    '你的工作是**审查**，不是执行。你看不到用户，也改不了任何东西。',
    '',
    '有一个助手声称它完成了一项任务。请判断：**根据下面这些材料，这个任务真的完成了吗？**',
    '',
    '## 用户的原始要求',
    request || '(未记录)',
    '',
    '## 助手列出的步骤',
    steps,
    '',
    '## 助手的结论',
    claim || '(没有说明)',
    '',
    '## 助手实际做过的操作和它们的真实结果',
    evidence,
    '',
    '## 怎么判',
    '',
    '你的任务是**找出还没完成的地方**。只有在你确实找不到任何遗漏时，才回答通过。',
    '',
    '判据与任务类型无关。用户要的可能是代码、一篇文章、一张图、一份表、一段数据、一次检索、一次整理、一批文件改名——你统统不看“这类活通常怎么做”，只看一件事：',
    '',
    '> **它说的，和它做的，对得上吗？**',
    '',
    '四问，任何一个答不上就能判未达成：',
    '',
    '1. **有对应吗**。声称做了某件事，证据里有与之对应的记录吗？说改了，就该有改动痕迹；说生成了，就该有产出；说查了，就该有检索或读取。',
    '2. **数得上吗**。声称做了 N 项，证据里能数出几项？说“三处都改了”而只见到一处，就是没做完。',
    '3. **都碰到了吗**。用户的每一项要求，在证据里都被碰过吗？有一项从头到尾没出现，就是没做完——不管它看起来多小。',
    '4. **结果是真的吗**。证据里的结果本身是成功吗？失败、报错、空输出、内容明显残缺或占位，都不算完成。',
    '',
    '**拿不准就判未达成**，并说清你在怀疑什么。宁可多跑一轮，不要放过一个假的完成。',
    '',
    '也不要因为“这类任务的完成度本来就没法定量”就放行。质量判不了，但“说做了的事是不是真做了”总能判。',
    '',
    '不要因为助手说完成了就认可。也不要给出修改建议——你只负责判断。',
    '',
    '## 输出格式（只输出这三行）',
    '',
    'VERDICT: met | not_met | impossible',
    'REASON: 一句话说明依据，引用具体的输出内容',
    'MISSING: 还缺什么（met 时写 none）',
  ].join('\n');
}

/// Parse the judge's answer.
///
/// A parse failure counts as **not met**, never as pass: an unreadable answer cannot confirm anything.
export function parseVerdict(raw) {
  const text = String(raw ?? '');
  const verdictLine = text.match(/VERDICT\s*[:：]\s*(met|not[_\s-]?met|impossible)/i);
  const reasonLine = text.match(/REASON\s*[:：]\s*(.+)/i);
  const missingLine = text.match(/MISSING\s*[:：]\s*(.+)/i);

  if (!verdictLine) {
    return {
      verdict: 'not_met',
      reason: '判官的回答没有给出明确结论，按未达成处理。',
      missing: truncate(text.trim(), 400) || '（空回答）',
      parsed: false,
    };
  }

  const raw_ = verdictLine[1].toLowerCase().replace(/[\s-]/g, '_');
  const verdict = raw_ === 'met' ? 'met' : raw_ === 'impossible' ? 'impossible' : 'not_met';

  return {
    verdict,
    reason: (reasonLine?.[1] || '').trim() || '（判官没有说明理由）',
    missing: (missingLine?.[1] || '').trim(),
    parsed: true,
  };
}

/// Runner shell for the judge.
///
/// `generate(prompt)` is injected: calling the model is the engine's job; this only asks and reads.
export class Judge {
  constructor({ generate, limit = 8 } = {}) {
    this.generate = generate;
    /// How many times one task may be judged. After that it goes to the user —
    /// two same-family models can argue till dawn; the user's time is finite.
    this.limit = limit;
    this.rounds = 0;
    this.last = null;
  }

  get exhausted() {
    return this.rounds >= this.limit;
  }

  async review({ request, plan, claim, evidence }) {
    if (typeof this.generate !== 'function') {
      return { verdict: 'not_met', reason: '判断器没有接上模型。', missing: '', parsed: false };
    }
    if (this.exhausted) {
      return {
        verdict: 'impossible',
        reason: `已经判断了 ${this.limit} 轮仍未通过，停止自动重试，交给你看。`,
        missing: '',
        parsed: true,
      };
    }

    this.rounds += 1;
    let raw;
    try {
      raw = await this.generate(reviewPrompt({
        request, plan, claim, evidence: condenseEvidence(evidence),
      }));
    } catch (error) {
      // A judge failure must never count as "pass".
      return {
        verdict: 'not_met',
        reason: `判断失败：${error?.message || error}`,
        missing: '',
        parsed: false,
      };
    }

    this.last = parseVerdict(raw);
    this.last.round = this.rounds;
    return this.last;
  }

  reset() {
    this.rounds = 0;
    this.last = null;
  }
}
