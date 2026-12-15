import type {
  AiChatRequest,
  AiChatResponse,
  AiCitation,
  Task,
  Term,
  Venue,
} from '@/types';
import { useProjectStore } from '@/store/useProjectStore';
import { fieldLabel } from '@/data/taxonomy';

/**
 * AI service abstraction.
 * V0.1 ships a deterministic local mock. It reads real project state so the
 * prototype feels grounded, but it does not call any language model and makes
 * no semantic guarantees beyond the demo dataset. Swap in a real provider by
 * implementing AiService.chat().
 */
export interface AiService {
  readonly id: string;
  readonly isSimulated: boolean;
  chat(request: AiChatRequest): Promise<AiChatResponse>;
}

const L = (zh: boolean, a: string, b: string) => (zh ? a : b);
const lines = (...items: string[]) => items.filter((x) => x !== undefined).join('\n');
const bullets = (items: string[]) => items.map((item) => '- ' + item).join('\n');
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function extractAbstract(content: string): string {
  const match = content.match(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/);
  return (match ? match[1] : '').replace(/\\[a-zA-Z]+/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

function countMatches(text: string, re: RegExp): number {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
}

function taskTitle(task: Task, zh: boolean): string {
  return zh && task.titleZh ? task.titleZh : task.title;
}

function projectData(projectId: string) {
  const state = useProjectStore.getState();
  const project = state.projects.find((p) => p.id === projectId) ?? state.projects[0];
  return {
    project,
    documents: state.documents.filter((d) => d.projectId === projectId),
    tables: state.tables.filter((t) => t.projectId === projectId),
    figures: state.figures.filter((f) => f.projectId === projectId),
    references: state.references.filter((r) => r.projectId === projectId),
    terms: state.terms.filter((t) => t.projectId === projectId),
    experiments: state.experiments.filter((e) => e.projectId === projectId),
    tasks: state.tasks.filter((t) => t.projectId === projectId),
    submissions: state.submissions.filter((s) => s.projectId === projectId),
    reviewComments: state.reviewComments.filter((c) => c.projectId === projectId),
    venues: state.venues,
  };
}

function polishAbstract(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const main = data.documents.find((d) => d.path === 'main.tex') ?? data.documents[0];
  const abstract = extractAbstract(main?.content ?? '');
  const wordCount = abstract.split(/\s+/).filter(Boolean).length;
  const frozenCount = countMatches(abstract, /frozen|no mask annotations|without mask annotations/gi);
  const rewrite = 'We introduce GeoAnchor, a lightweight anchor-alignment framework that couples frozen CLIP features with a compact semantic anchor bank for open-vocabulary overhead segmentation.';
  const content = zh
    ? lines(
        '已读取 main.tex 的摘要（约 ' + wordCount + ' 词）。整体结构是「任务 → 领域差异 → 现有方法不足 → 方法 → 结果」，逻辑闭合；以下三处可以更克制、更有说服力：',
        '',
        '### 审阅建议',
        bullets([
          '**收紧方法句**：摘要开头连续给出 bidirectional refinement 与 semantic consistency，信息密度偏高。建议先给一句直觉，再落到模块名。',
          '**合并重复限定**：全文有 ' + frozenCount + ' 处强调 frozen / no mask annotations，保留一处最强表述即可，避免稀释贡献。',
          '**移出原型声明**：最后一句 “All results in this draft are simulated demo data.” 是原型数据声明，正式投稿时应删除或移到 reproducibility statement。',
        ]),
        '',
        '### 演示改写片段（首句）',
        '> ' + rewrite,
        '',
        '### 建议的下一步',
        bullets([
          '在编辑器中打开 main.tex，用上面一句替换当前首句，检查与第二句的衔接。',
          '把结果句中的 “6.8 points” 与 Table 1 的模拟数值再次核对，确保主结果与消融一致。',
          '当前为演示模式，以上为基于项目文本的模拟审阅建议，未调用真实模型。',
        ]),
      )
    : lines(
        'I read the abstract in main.tex (~' + wordCount + ' words). The structure is complete (task → domain gap → limitation → method → results). Three restrained edits would make it stronger:',
        '',
        '### Editorial notes',
        bullets([
          '**Tighten the method sentence**: bidirectional refinement and semantic consistency arrive back-to-back; give the intuition first, then the module names.',
          '**Merge repeated qualifiers**: frozen / no mask annotations appears ' + frozenCount + ' times. Keep the strongest claim once.',
          '**Move the prototype disclaimer**: “All results in this draft are simulated demo data.” belongs in a reproducibility statement, not the abstract.',
        ]),
        '',
        '### Simulated rewrite (opening sentence)',
        '> ' + rewrite,
        '',
        '### Suggested next steps',
        bullets([
          'Open main.tex and replace the opening sentence with the rewrite; check the transition into sentence two.',
          'Re-check the “6.8 points” gain against the simulated numbers in Table 1.',
          'Demo mode: this is a simulated review based on your local project text; no model was called.',
        ]),
      );
  return {
    content,
    citations: [
      { kind: 'file', id: main?.id ?? 'doc-main', label: 'main.tex', detail: 'GeoAnchor working manuscript' },
      { kind: 'paragraph', id: 'abstract', label: 'Abstract · main.tex', detail: zh ? '摘要段落（段落引用）' : 'Abstract paragraph' },
    ],
    actions: [
      { id: 'copy-rewrite', kind: 'copy', label: L(zh, '复制改写首句', 'Copy rewritten sentence'), payload: rewrite },
      { id: 'open-main', kind: 'navigate', label: L(zh, '打开 main.tex', 'Open main.tex'), module: 'editor', tabKind: 'file', targetId: main?.id },
    ],
  };
}

function termAudit(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const terms = data.terms;
  const approved = terms.filter((t) => t.status === 'approved');
  const pending = terms.filter((t) => t.status === 'pending');
  const review = terms.filter((t) => t.status === 'needs_review');
  const main = data.documents.find((d) => d.path === 'main.tex');
  const text = main?.content ?? '';
  const checks: Array<{ term: Term; count: number }> = terms.map((term) => ({
    term,
    count: countMatches(text, new RegExp(escapeRegex(term.en), 'gi')),
  }));
  const pendingLines = [...review, ...pending].slice(0, 4).map((t) => {
    const c = checks.find((x) => x.term.id === t.id)?.count ?? 0;
    const status = t.status === 'needs_review' ? L(zh, '需复核', 'needs review') : L(zh, '待确认', 'pending');
    return '**' + t.zh + ' / ' + t.en + '**（' + status + '）— ' + L(zh, '正文出现 ' + c + ' 次', c + ' occurrences in main.tex') + (t.note ? ' · ' + t.note : '');
  });
  const anchorCount = checks.find((x) => x.term.id === 'term-anchor')?.count ?? 0;
  const alignmentCount = checks.find((x) => x.term.id === 'term-alignment')?.count ?? 0;
  const content = zh
    ? lines(
        '术语库共 ' + terms.length + ' 条：已通过 ' + approved.length + ' · 待确认 ' + pending.length + ' · 需复核 ' + review.length + '。',
        '',
        '### 需要人工确认的词条',
        bullets(pendingLines.length ? pendingLines : ['当前没有待确认或需复核的词条。']),
        '',
        '### 正文一致性扫描',
        bullets([
          '“semantic anchor” 在 main.tex 中出现 ' + anchorCount + ' 次；“anchor alignment” 出现 ' + alignmentCount + ' 次。',
          '建议在 Abstract 首次出现处给出全称与缩写，并在 Method 定义语义锚点时保持同一写法。',
          '“prompt learning” 词条仍标记为需复核：审稿人 R1 要求明确与 prompt-based adaptation 的区别，可在 Related Work 中集中说明。',
        ]),
        '',
        '以上为基于本地术语库与 main.tex 的确定性演示检查，未调用真实模型。',
      )
    : lines(
        'Terminology bank: ' + terms.length + ' entries — ' + approved.length + ' approved · ' + pending.length + ' pending · ' + review.length + ' needs review.',
        '',
        '### Entries needing human confirmation',
        bullets(pendingLines.length ? pendingLines : ['No pending or review-needed terms right now.']),
        '',
        '### Manuscript consistency scan',
        bullets([
          '“semantic anchor” appears ' + anchorCount + ' times in main.tex; “anchor alignment” appears ' + alignmentCount + ' times.',
          'Define each term at first use in the Abstract and keep the same spelling in Method.',
          '“prompt learning” is flagged for review: Reviewer 1 asked for a sharper contrast with prompt-based adaptation.',
        ]),
        '',
        'This is a deterministic demo check over your local term bank and main.tex; no model was called.',
      );
  return {
    content,
    citations: [
      { kind: 'file', id: main?.id ?? 'doc-main', label: 'main.tex', detail: 'Terminology scan source' },
      ...(pending[0] || review[0] ? [{ kind: 'reference' as const, id: (pending[0] || review[0]).sourceRefId ?? 'term', label: (pending[0] || review[0]).sourcePaper, detail: '术语来源论文' }] : []),
    ],
    actions: [
      { id: 'open-terms', kind: 'navigate', label: L(zh, '打开术语库', 'Open terminology bank'), module: 'literature' },
      { id: 'open-main', kind: 'navigate', label: L(zh, '在编辑器中核对', 'Check in editor'), module: 'editor', tabKind: 'file', targetId: main?.id },
    ],
  };
}

function experimentAnalysis(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const exps = data.experiments;
  const done = exps.filter((e) => e.status === 'completed');
  const running = exps.filter((e) => e.status === 'running');
  const miou = (e: (typeof exps)[number]) => e.metrics.find((m) => m.name === 'mIoU')?.value;
  const ranked = done.filter((e) => miou(e) !== undefined).sort((a, b) => (miou(b) ?? 0) - (miou(a) ?? 0));
  const best = ranked[0];
  const geoB = done.find((e) => e.id === 'exp-001');
  const noAlign = done.find((e) => e.id === 'exp-006');
  const table = data.tables[0];
  const content = zh
    ? lines(
        '已读取当前项目 ' + exps.length + ' 条实验记录（已完成 ' + done.length + '，运行中 ' + running.length + '），并与 Table 1 的主结果做了交叉核对。',
        '',
        '### 主要观察',
        bullets([
          best ? '**最佳主结果**：' + best.name + ' 达到 mIoU ' + (miou(best) ?? '—') + '%，但 FPS 仅 ' + (best.metrics.find((m) => m.name === 'FPS')?.value ?? '—') + '，吞吐下降需要在 Discussion 中正面回应。' : '暂无可比较的主结果。',
          geoB && noAlign ? '**锚点对齐消融**：移除 anchor alignment 后 mIoU 从 ' + (miou(geoB) ?? '—') + ' 降到 ' + (miou(noAlign) ?? '—') + '（−' + ((miou(geoB) ?? 0) - (miou(noAlign) ?? 0)).toFixed(1) + ' 点），与正文 Sec. 4.3 的表述一致。' : '消融记录尚不完整。',
          running.length ? '**运行中**：' + running.map((e) => e.name + '（' + (e.progress ?? 0) + '%）').join('、') + '；完成后应补充到缩放消融与 Rebuttal。' : '当前没有运行中的实验。',
        ]),
        '',
        '### 仍缺失的证据（对照审稿意见）',
        bullets([
          '峰值 GPU 显存、FLOPs 与模块级延迟拆解（Reviewer 2, R2.2）。',
          '组件级消融：anchor initialization / bidirectional refinement / orthogonality loss 分开报告（Reviewer 2, R2.3）。',
          'Potsdam 或 iSAID 上的零样本结果（Reviewer 3）。',
        ]),
        '',
        '### 建议动作',
        bullets([
          '先完成 2.4M 锚点缩放实验，再把 Table 1 的模拟数值与实验台账逐项核对。',
          '在 Smart Table 中为 Params 与 FPS 列保留 lower / higher 方向，确保自动加粗与下划线规则正确。',
          '数值均为原型演示数据；当前为模拟分析，未调用真实模型。',
        ]),
      )
    : lines(
        'I read ' + exps.length + ' experiment records (' + done.length + ' completed, ' + running.length + ' running) and cross-checked them against Table 1.',
        '',
        '### Key observations',
        bullets([
          best ? '**Best main result**: ' + best.name + ' reaches mIoU ' + (miou(best) ?? '—') + '%, but FPS drops to ' + (best.metrics.find((m) => m.name === 'FPS')?.value ?? '—') + '; address the throughput trade-off in Discussion.' : 'No comparable main result yet.',
          geoB && noAlign ? '**Anchor-alignment ablation**: removing anchor alignment lowers mIoU from ' + (miou(geoB) ?? '—') + ' to ' + (miou(noAlign) ?? '—') + ' (−' + ((miou(geoB) ?? 0) - (miou(noAlign) ?? 0)).toFixed(1) + ' pts), consistent with Sec. 4.3.' : 'Ablation records are incomplete.',
          running.length ? '**Running now**: ' + running.map((e) => e.name + ' (' + (e.progress ?? 0) + '%)').join(', ') + '. Add results to the scaling ablation and rebuttal when done.' : 'No experiments are currently running.',
        ]),
        '',
        '### Missing evidence (mapped to reviews)',
        bullets([
          'Peak GPU memory, FLOPs and module-level latency breakdown (Reviewer 2, R2.2).',
          'Component-level ablations isolating anchor initialization, bidirectional refinement and orthogonality loss (Reviewer 2, R2.3).',
          'Zero-shot results on Potsdam or iSAID (Reviewer 3).',
        ]),
        '',
        '### Suggested actions',
        bullets([
          'Finish the 2.4M-anchor scaling run, then verify Table 1 cells against the experiment log.',
          'Keep Params and FPS directions set to lower / higher in Smart Table so bold and underline rules stay correct.',
          'All numbers are simulated demo data; this is a mock analysis, not a model call.',
        ]),
      );
  return {
    content,
    citations: [
      ...(table ? [{ kind: 'table' as const, id: table.id, label: 'Table 1 · Main results', detail: 'Smart Table data' }] : []),
      ...exps.slice(0, 3).map((e) => ({ kind: 'experiment' as const, id: e.id, label: e.name, detail: e.runId })),
    ],
    actions: [
      { id: 'open-exp', kind: 'navigate', label: L(zh, '打开实验工作台', 'Open Experiments'), module: 'experiment' },
      ...(table ? [{ id: 'open-table', kind: 'navigate' as const, label: L(zh, '打开智能表格', 'Open Smart Table'), module: 'editor' as const, tabKind: 'table' as const, targetId: table.id }] : []),
    ],
  };
}

function venueMatch(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const project = data.project;
  const titleTokens = (project?.title ?? '').toLowerCase().split(/[^a-z]+/).filter((t) => t.length > 4);
  const scored = data.venues
    .map((venue: Venue) => {
      let score = 42;
      if (venue.fields.includes(project?.field ?? '')) score += 24;
      if (venue.tags?.some((tag) => titleTokens.includes(tag.toLowerCase()))) score += 12;
      if (/remote|vision|segmentation/i.test(venue.description + ' ' + (venue.descriptionZh ?? '')) && /remote sensing|segmentation/i.test(project?.title ?? '')) score += 8;
      if (venue.favorite) score += 5;
      if (venue.ccf === 'A') score += 6;
      return { venue, score: Math.min(97, score) };
    })
    .sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);
  const deadline = (v: Venue) => v.submissionDeadline ?? (v.kind === 'journal' ? L(zh, '滚动投稿', 'rolling submissions') : '—');
  const list = top.map(({ venue, score }, i) => {
    const kind = venue.kind === 'conference' ? L(zh, '会议', 'Conference') : L(zh, '期刊', 'Journal');
    return (i + 1) + '. **' + venue.shortName + ' ' + (venue.year ?? '') + '** · ' + kind + ' · CCF ' + venue.ccf + ' · ' + L(zh, '匹配度', 'match') + ' ' + score + '% — ' + L(zh, '模拟截稿：', 'mock deadline: ') + deadline(venue);
  });
  const content = zh
    ? lines(
        '基于 “' + project.title + '” 的主题（' + fieldLabel(project.field, 'zh') + '）与当前进度，我从模拟会议/期刊库中给出以下匹配结果：',
        '',
        '### 推荐目标',
        bullets(list.length ? list : ['当前项目库暂无会议或期刊数据。']),
        '',
        '### 决策建议',
        bullets([
          '**CVPR 2027（模拟目标）**：方向最匹配，但截稿临近，优先保证主结果与消融完整；当前主稿进度 ' + project.progress + '%。',
          '**TGRS / ISPRS 类期刊**：如果 2.4M 锚点缩放与额外数据集来不及完成，可考虑转为期刊扩展版；审稿周期更长但补实验空间更充分。',
          '所有截稿日期、审稿周期与分区信息均为演示模拟数据，未连接 CCFDDL 或官方来源，请以官网为准。',
        ]),
        '',
        '当前为演示模式，匹配分数由本地规则计算，未调用真实模型。',
      )
    : lines(
        'Based on the topic of “' + project.title + '” (' + fieldLabel(project.field, 'en') + ') and current progress, here are the closest matches in the simulated venue catalogue:',
        '',
        '### Recommended targets',
        bullets(list.length ? list : ['No venue data available in the project store.']),
        '',
        '### Decision notes',
        bullets([
          '**CVPR 2027 (simulated target)**: strongest topical fit, but the deadline is close. Prioritize main results and ablations; manuscript progress is ' + project.progress + '%.',
          '**TGRS / ISPRS-style journals**: if the scaling and extra-dataset runs cannot finish in time, a journal extension gives more room for evidence, at the cost of a longer cycle.',
          'All deadlines, review cycles and quartile data are simulated demo values. CCFDDL and official sources are not connected; verify on the official site.',
        ]),
        '',
        'Demo mode: match scores are computed by local heuristics, not a model.',
      );
  return {
    content,
    citations: top.map(({ venue, score }) => ({ kind: 'venue' as const, id: venue.id, label: venue.shortName + ' ' + (venue.year ?? ''), detail: 'Match ' + score + '% · simulated data' })),
    actions: [{ id: 'open-venue', kind: 'navigate', label: L(zh, '打开投稿中心', 'Open Venue Center'), module: 'venue' }],
  };
}

function reviewPrep(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const submission = data.submissions.find((s) => s.status === 'major_revision') ?? data.submissions[0];
  const comments = data.reviewComments.filter((c) => c.submissionId === submission?.id);
  const open = comments.filter((c) => c.status === 'open' || c.status === 'in_progress');
  const addressed = comments.filter((c) => c.status === 'addressed');
  const shown = open.slice(0, 4).map((c) => '**' + c.reviewer + ' · ' + c.category + '** — ' + (zh && c.contentZh ? c.contentZh : c.content).slice(0, 110) + (c.content.length > 110 ? '…' : ''));
  const content = zh
    ? lines(
        submission
          ? '当前投稿记录：' + submission.venueName + '（模拟）· 状态：' + submission.status + ' · 共 ' + comments.length + ' 条审稿意见，其中 ' + open.length + ' 条待处理、' + addressed.length + ' 条已回应。'
          : '当前项目暂无投稿记录。',
        '',
        '### 建议的 Rebuttal 结构',
        bullets([
          '**Opening（2–3 句）**：感谢审稿人，概括本轮新增实验与修改（新增显存/FLOPs、组件消融、额外数据集）。',
          '**R2.2 计算开销**：先给峰值显存与延迟拆解表，再说明 anchor bank 仅增加 6.2M 参数与 1.4 ms/图，最后承认大模型 FPS 下降并给出适用场景。',
          '**R2.3 组件级消融**：逐项报告 anchor initialization、bidirectional refinement、orthogonality loss 的贡献，并说明与 2.4M 缩放实验的关系。',
          '**R2.1 零样本协议**：用一段话明确评测类别排除规则、文本提示与数据划分，承诺补充 per-class 结果。',
          '**Closing**：列出所有修改位置（Sec. 3.3 / Sec. 4.1 / Table 2 / Supplementary），便于 AC 核对。',
        ]),
        '',
        '### 当前待回应要点',
        bullets(shown.length ? shown : ['所有审稿意见均已标记为已回应或暂缓。']),
        '',
        '### 与正文的联动',
        bullets([
          'Eq. (3) 的符号说明与复杂度分析仍需补写（Reviewer 1, R1.2）；建议在 main.tex 的 Method 节修改后再更新 Rebuttal 中的行号引用。',
          'Table 1 的策略说明已自动加粗最优、下划线标记次优，与 Rebuttal 中的数值引用保持一致。',
        ]),
        '',
        '当前为演示模式，以上为基于项目审稿记录的模拟草稿，未调用真实模型。',
      )
    : lines(
        submission
          ? 'Current submission: ' + submission.venueName + ' (simulated) · status: ' + submission.status + ' · ' + comments.length + ' review points, ' + open.length + ' open and ' + addressed.length + ' addressed.'
          : 'No submission record for this project yet.',
        '',
        '### Suggested rebuttal structure',
        bullets([
          '**Opening (2–3 sentences)**: thank reviewers and summarize new evidence (memory/FLOPs, component ablations, extra benchmark).',
          '**R2.2 Overhead**: lead with a peak-memory and latency breakdown, note the +6.2M parameters / +1.4 ms per image, then acknowledge the FPS drop on the large model.',
          '**R2.3 Component ablations**: report anchor initialization, bidirectional refinement and orthogonality loss separately, and connect them to the 2.4M scaling run.',
          '**R2.1 Zero-shot protocol**: state the class-exclusion rule, prompts and splits in one paragraph, and commit to per-class results.',
          '**Closing**: list every changed location (Sec. 3.3 / Sec. 4.1 / Table 2 / Supplementary) so the AC can verify.',
        ]),
        '',
        '### Open points to address',
        bullets(shown.length ? shown : ['All review points are marked addressed or deferred.']),
        '',
        '### Manuscript linkage',
        bullets([
          'Eq. (3) notation and complexity analysis still need work (Reviewer 1, R1.2); update main.tex Method before citing line numbers in the rebuttal.',
          'Table 1 auto-highlights best and second-best values; keep rebuttal numbers consistent with it.',
        ]),
        '',
        'Demo mode: this simulated draft is grounded in your local review records; no model was called.',
      );
  return {
    content,
    citations: submission ? [{ kind: 'file', id: submission.id, label: submission.venueName + ' submission record', detail: 'Simulated review data' }] : [],
    actions: [{ id: 'open-review', kind: 'navigate', label: L(zh, '打开审稿返修中心', 'Open Review Center'), module: 'review' }],
  };
}

function tableCaption(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const table = data.tables[0];
  const captionEn = 'Zero-shot semantic segmentation on LoveDA and DeepGlobe (simulated). Best results per metric are shown in bold and second-best are underlined; arrows indicate whether higher or lower is better. All numbers are demo data.';
  const content = zh
    ? lines(
        table
          ? '已读取智能表格 “' + table.label + '”：' + table.rows.length + ' 行 × ' + table.columns.length + ' 列，当前为 ' + table.placement + ' / ' + table.style + '，自动加粗=' + (table.autoHighlight ? '开' : '关') + '，次优下划线=' + (table.markSecondBest ? '开' : '关') + '。'
          : '当前项目还没有智能表格。',
        '',
        '### 标题优化建议',
        bullets([
          '**先给结论再给说明**：当前标题把加粗/下划线规则写在 caption 中，读者需要在表与文字之间来回对照；可保持规则说明，但建议把数据集与“模拟数据”声明放在第一句。',
          '**明确指标方向**：在表头保留 ↑/↓，caption 中用一句话说明箭头含义，减少审稿人误解 Params 与 FPS 的优化方向。',
          '**英文建议版本**：' + captionEn,
        ]),
        '',
        '### 表格一致性检查',
        bullets([
          'mIoU 与 OA 为 higher-is-better，Params 为 lower-is-better，FPS 为 higher-is-better；当前方向配置正确。',
          '主结果表中 GeoAnchor (ViT-B/16) 的 mIoU 为最优，GeoAnchor (ViT-L/14) 为次优；Params 列最优为 CLIPSeg，次优为 MaskCLIP/SCLIP（并列 86.2）。',
          '若正文引用数值，请与 Table 1 和实验台账保持同步；当前所有数值均为演示模拟数据。',
        ]),
        '',
        '当前为演示模式，未调用真实模型。',
      )
    : lines(
        table
          ? 'I read the Smart Table “' + table.label + '”: ' + table.rows.length + ' rows × ' + table.columns.length + ' columns, ' + table.placement + ' / ' + table.style + ', auto-bold=' + (table.autoHighlight ? 'on' : 'off') + ', second-best underline=' + (table.markSecondBest ? 'on' : 'off') + '.'
          : 'This project has no Smart Table yet.',
        '',
        '### Caption suggestions',
        bullets([
          '**Lead with the setting**: keep the bold/underline convention but open with the dataset scope and the demo-data note.',
          '**Explain arrows once**: keep ↑/↓ in headers and state in the caption that they mark higher/lower-is-better metrics.',
          '**Suggested English caption**: ' + captionEn,
        ]),
        '',
        '### Consistency check',
        bullets([
          'mIoU and OA are higher-is-better, Params is lower-is-better, FPS is higher-is-better; directions are configured correctly.',
          'GeoAnchor (ViT-B/16) is best on mIoU and GeoAnchor (ViT-L/14) is second-best; CLIPSeg leads Params, with MaskCLIP and SCLIP tied at 86.2.',
          'Keep numbers in sync with Table 1 and the experiment log; all values are simulated demo data.',
        ]),
        '',
        'Demo mode: no model was called.',
      );
  return {
    content,
    citations: table ? [{ kind: 'table', id: table.id, label: 'Table 1 · Main results', detail: 'Smart Table' }] : [],
    actions: [
      { id: 'copy-caption', kind: 'copy', label: L(zh, '复制英文 caption', 'Copy English caption'), payload: captionEn },
      ...(table ? [{ id: 'open-table', kind: 'navigate' as const, label: L(zh, '打开智能表格', 'Open Smart Table'), module: 'editor' as const, tabKind: 'table' as const, targetId: table.id }] : []),
    ],
  };
}

function nextSteps(projectId: string, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const project = data.project;
  const openTasks = data.tasks.filter((t) => t.status !== 'done').sort((a, b) => (a.dueDate ?? 'z').localeCompare(b.dueDate ?? 'z'));
  const top = openTasks.slice(0, 4);
  const days = project.deadline ? Math.max(0, Math.ceil((new Date(project.deadline).getTime() - Date.now()) / 86400000)) : null;
  const taskLines = top.map((t, i) => (i + 1) + '. **' + taskTitle(t, zh) + '** — ' + L(zh, '截止 ', 'due ') + (t.dueDate ? new Date(t.dueDate).toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }) : L(zh, '未设置', 'unscheduled')) + (t.status === 'in_progress' ? L(zh, ' · 进行中', ' · in progress') : ''));
  const content = zh
    ? lines(
        '项目 ' + project.name + ' 当前进度 ' + project.progress + '%，目标 ' + project.targetVenue + (days !== null ? '（模拟截稿还有 ' + days + ' 天）' : '') + '。共有 ' + openTasks.length + ' 项未完成任务。',
        '',
        '### 未来三天优先级',
        bullets(taskLines.length ? taskLines : ['当前没有待办任务，可以开始准备投稿材料。']),
        '',
        '### 时间分配建议',
        bullets([
          '**先清阻塞项**：Reviewer 2 的计算开销与组件消融直接决定 Rebuttal 与 Table 2，应在 12 月 16–17 日前完成。',
          '**再改正文**：Introduction 贡献段与 Eq. (3) 说明是写作类高优任务，可在实验运行期间并行推进。',
          '**最后做投稿检查**：匿名化、页数、补充材料与 reproducibility statement 建议预留至少 2 天。',
        ]),
        '',
        '当前为演示模式，建议由任务清单与截稿时间推导，未调用真实模型。',
      )
    : lines(
        'Project ' + project.name + ' is at ' + project.progress + '%, targeting ' + project.targetVenue + (days !== null ? ' (simulated deadline in ' + days + ' days)' : '') + '. ' + openTasks.length + ' tasks are still open.',
        '',
        '### Priorities for the next three days',
        bullets(taskLines.length ? taskLines : ['No open tasks — start preparing submission materials.']),
        '',
        '### Time allocation',
        bullets([
          '**Unblock first**: Reviewer 2 overhead evidence and component ablations drive the rebuttal and Table 2; finish before Dec 16–17.',
          '**Then prose**: the Introduction contribution paragraph and Eq. (3) explanation are high-impact writing tasks that can run in parallel with experiments.',
          '**Final submission check**: reserve at least two days for anonymization, page limit, supplementary material and the reproducibility statement.',
        ]),
        '',
        'Demo mode: derived from the local task list and mock deadline; no model was called.',
      );
  return {
    content,
    citations: [{ kind: 'file', id: 'doc-main', label: 'main.tex', detail: 'Working manuscript' }],
    actions: [
      { id: 'open-review', kind: 'navigate', label: L(zh, '查看返修任务', 'Open review tasks'), module: 'review' },
      { id: 'open-editor', kind: 'navigate', label: L(zh, '继续写作', 'Continue writing'), module: 'editor' },
    ],
  };
}

function fallback(projectId: string, message: string, req: AiChatRequest, zh: boolean): AiChatResponse {
  const data = projectData(projectId);
  const project = data.project;
  const pendingTerms = data.terms.filter((t) => t.status !== 'approved').length;
  const openTasks = data.tasks.filter((t) => t.status !== 'done').length;
  const refs = data.references.length;
  const attached = req.citations.length
    ? L(zh, '你附带了 ' + req.citations.length + ' 项上下文引用（' + req.citations.map((c) => c.label).join('、') + '）。', 'You attached ' + req.citations.length + ' context item(s): ' + req.citations.map((c) => c.label).join(', ') + '.')
    : L(zh, '本次没有手动附加引用，我会使用项目级上下文。', 'No explicit context was attached, so I used project-level context.');
  const content = zh
    ? lines(
        '已收到你的请求：“' + message.slice(0, 80) + (message.length > 80 ? '…' : '') + '”',
        '',
        attached,
        '',
        '### 当前项目上下文',
        bullets([
          '**' + project.name + '** — ' + project.title,
          '写作进度 ' + project.progress + '% · 目标 ' + project.targetVenue + ' · 待办任务 ' + openTasks + ' 项',
          '文献 ' + refs + ' 篇 · 实验 ' + data.experiments.length + ' 条 · 术语 ' + data.terms.length + ' 条（' + pendingTerms + ' 条待确认）',
        ]),
        '',
        '当前 V0.1 的 AI 助手为本地演示模拟服务，尚未接入真实大模型；我可以围绕以下方向给出结构化建议：',
        bullets([
          '**润色摘要**：基于 main.tex 的摘要给出克制的改写建议。',
          '**检查术语一致性**：扫描术语库中待确认词条及正文出现次数。',
          '**分析实验结果**：汇总主结果、消融缺口与审稿人关注点。',
          '**准备 Rebuttal**：按审稿意见梳理回应结构与待补证据。',
          '**推荐投稿目标**：基于主题和进度从模拟会议/期刊库中匹配。',
        ]),
        '',
        '你可以点击上方快捷操作，或直接描述更具体的写作任务。',
      )
    : lines(
        'Request received: “' + message.slice(0, 80) + (message.length > 80 ? '…' : '') + '”',
        '',
        attached,
        '',
        '### Current project context',
        bullets([
          '**' + project.name + '** — ' + project.title,
          'Progress ' + project.progress + '% · Target ' + project.targetVenue + ' · ' + openTasks + ' open tasks',
          refs + ' references · ' + data.experiments.length + ' experiments · ' + data.terms.length + ' terms (' + pendingTerms + ' pending)',
        ]),
        '',
        'The V0.1 assistant is a local simulated service with no real model connected. I can help with structured guidance in these areas:',
        bullets([
          '**Polish the abstract** using the current text in main.tex.',
          '**Audit terminology** across the term bank and manuscript.',
          '**Analyze experiments** and map gaps to reviewer concerns.',
          '**Prepare a rebuttal** structured around open review points.',
          '**Match venues** against the topic and progress using the simulated catalogue.',
        ]),
        '',
        'Pick a quick action above or describe a more specific writing task.',
      );
  return {
    content,
    citations: [{ kind: 'file', id: 'doc-main', label: 'main.tex', detail: 'Project manuscript' }],
    actions: [
      { id: 'open-editor', kind: 'navigate', label: L(zh, '打开论文编辑器', 'Open Paper Editor'), module: 'editor' },
      { id: 'open-dashboard', kind: 'navigate', label: L(zh, '返回科研首页', 'Back to Dashboard'), module: 'dashboard' },
    ],
  };
}

function routeAction(request: AiChatRequest, zh: boolean): AiChatResponse {
  const { projectId, message, quickActionId } = request;
  const q = (quickActionId ?? '').toLowerCase();
  const m = message.toLowerCase();
  if (q === 'polishabstract' || /摘要|abstract|润色|polish/.test(q + ' ' + m)) return polishAbstract(projectId, zh);
  if (q === 'termaudit' || /术语|terminolog|term|一致性/.test(q + ' ' + m)) return termAudit(projectId, zh);
  if (q === 'experimentanalysis' || /实验|experiment|结果|消融|ablation/.test(q + ' ' + m)) return experimentAnalysis(projectId, zh);
  if (q === 'venuematch' || /投稿|venue|会议|期刊|ccf|match/.test(q + ' ' + m)) return venueMatch(projectId, zh);
  if (q === 'reviewprep' || /rebuttal|审稿|回复|返修|review/.test(q + ' ' + m)) return reviewPrep(projectId, zh);
  if (q === 'tablecaption' || /表格|table|caption|标题/.test(q + ' ' + m)) return tableCaption(projectId, zh);
  if (q === 'nextsteps' || /下一步|计划|priority|todo|任务|next/.test(q + ' ' + m)) return nextSteps(projectId, zh);
  return fallback(projectId, message, request, zh);
}

export const mockAiService: AiService = {
  id: 'eastex-simulated-ai',
  isSimulated: true,
  async chat(request) {
    await wait(650 + Math.min(600, request.message.length * 4));
    return routeAction(request, request.locale === 'zh');
  },
};

export function buildMockResponse(request: AiChatRequest): AiChatResponse {
  return routeAction(request, request.locale === 'zh');
}
