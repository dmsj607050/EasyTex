import { CheckCircle2, CircleAlert, LoaderCircle, Wrench } from 'lucide-react';
import type { AiToolStep } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';

/** UI-side step type: title is already localized when the step is created. */
export type AiUiToolStep = AiToolStep;

const TOOL_FALLBACK_TITLES: Record<string, { zh: string; en: string }> = {
  getProjectContext: { zh: '读取项目上下文', en: 'Read project context' },
  searchLiterature: { zh: '检索项目文献', en: 'Search literature' },
  getPaperSection: { zh: '读取论文章节', en: 'Read paper section' },
  listPaperObjects: { zh: '读取论文图表对象', en: 'List paper objects' },
  getFigureProperties: { zh: '读取图片属性', en: 'Read figure properties' },
  getTableData: { zh: '读取实验表格', en: 'Read table data' },
  getCompileDiagnostics: { zh: '读取编译诊断', en: 'Read compile diagnostics' },
  checkTerminology: { zh: '检查术语一致性', en: 'Check terminology' },
  getExperimentSummary: { zh: '汇总实验数据', en: 'Summarize experiments' },
  proposeTextPatch: { zh: '生成文本修改方案', en: 'Propose text patch' },
  proposeTableFormatting: { zh: '生成表格补丁', en: 'Propose table formatting' },
  proposeFigureLayout: { zh: '生成图片排版方案', en: 'Propose figure layout' },
  proposeTableLayout: { zh: '生成表格排版方案', en: 'Propose table layout' },
  proposeCompileFix: { zh: '生成编译修复方案', en: 'Propose compile fix' },
  createLayoutIntent: { zh: '创建排版意图', en: 'Create layout intent' },
  validateSourcePatch: { zh: '校验源码补丁', en: 'Validate source patch' },
  validateTableFormatting: { zh: '校验表格格式化', en: 'Validate table formatting' },
  trialCompile: { zh: '试编译', en: 'Trial compile' },
  getLayoutValidation: { zh: '验证排版', en: 'Read layout validation' },
  comparePdfGeometry: { zh: '对比 PDF 几何', en: 'Compare PDF geometry' },
};

/** Human-readable step title: server titleZh (zh) / title (en), with a local fallback map. */
export function toolStepDisplayTitle(
  name: string,
  title: string | undefined,
  titleZh: string | undefined,
  locale: 'zh' | 'en',
): string {
  if (locale === 'zh') {
    if (titleZh && titleZh.trim()) return titleZh;
    const fallback = TOOL_FALLBACK_TITLES[name];
    if (fallback) return fallback.zh;
    return title || name;
  }
  if (title && title.trim()) return title;
  const fallback = TOOL_FALLBACK_TITLES[name];
  if (fallback) return fallback.en;
  return titleZh || name;
}

export function AiToolTimeline({ steps }: { steps: AiUiToolStep[] }) {
  const { t } = useI18n();
  if (!steps || steps.length === 0) return null;
  const doneCount = steps.filter((step) => step.status === 'done').length;
  const running = steps.some((step) => step.status === 'running');
  return (
    <div
      data-testid="ai-tool-calls"
      data-running={running ? 'true' : 'false'}
      className="mb-2 overflow-hidden rounded-lg border border-line bg-surface/60"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line/70 px-2.5 py-1.5">
        <span className="eyebrow flex items-center gap-1.5">
          <Wrench className="h-3 w-3 text-accent" aria-hidden="true" />
          {t('ai.tools.title')}
        </span>
        <span className="text-[9.5px] text-faint">{t('ai.tools.progress', { done: doneCount, total: steps.length })}</span>
      </div>
      <ol className="space-y-0.5 p-1.5">
        {steps.map((step) => {
          const Icon = step.status === 'running' ? LoaderCircle : step.status === 'done' ? CheckCircle2 : CircleAlert;
          return (
            <li
              key={step.id}
              data-testid={'ai-tool-step-' + step.id}
              data-status={step.status}
              data-tool={step.name}
              className={cn(
                'flex items-start gap-2 rounded-md px-1.5 py-1 text-[11px] leading-snug',
                step.status === 'error' ? 'bg-danger-soft/40' : step.status === 'running' ? 'bg-accent-soft/40' : '',
              )}
            >
              <Icon
                className={cn(
                  'mt-0.5 h-3 w-3 shrink-0',
                  step.status === 'running' ? 'animate-spin-slow text-accent' : step.status === 'done' ? 'text-ok' : 'text-danger',
                )}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('font-medium', step.status === 'error' ? 'text-danger' : 'text-ink-2')}>{step.title}</span>
                  <span
                    className={cn(
                      'rounded-sm border px-1 py-[1px] text-[9px] font-medium uppercase tracking-[0.04em]',
                      step.status === 'running'
                        ? 'border-accent-line/50 bg-accent-soft text-accent'
                        : step.status === 'done'
                          ? 'border-ok/25 bg-ok-soft text-ok'
                          : 'border-danger/25 bg-danger-soft text-danger',
                    )}
                  >
                    {t('ai.tools.status.' + step.status)}
                  </span>
                </div>
                {step.summary ? <div className="mt-0.5 break-words text-[10px] leading-snug text-muted">{step.summary}</div> : null}
                {step.argsPreview && step.status === 'running' ? (
                  <div className="mono mt-0.5 truncate text-[9.5px] text-faint" title={step.argsPreview}>
                    {step.argsPreview}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
