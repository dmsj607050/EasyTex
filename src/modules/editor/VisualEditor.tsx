import { useCallback, useMemo, type ReactNode } from 'react';
import {
  AlertTriangle,
  Eye,
  FileCode2,
  FileText,
  Info,
  LayoutPanelTop,
  PenLine,
  Table2,
} from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import type { Document } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { findMainDocument } from '@/lib/sourceInsert';
import { openDocumentTab, openLayoutTab, openTableTab } from '@/lib/navigation';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { cn } from '@/lib/cn';
import { lineForOffset, parseDocument, type BodyBlock } from './latexParser';
import { latexToHtml } from './latexInline';
import {
  buildVisualInlineContext,
  orderProjectFigures,
  orderProjectTables,
} from './pdfModel';
import { emitSourceCommand } from './editorBus';
import { EditableInline, type EditableTag } from './EditableInline';
import { KatexSpan } from './KatexSpan';
import { FigureImage } from './FigureImage';
import { TablePreview } from './TablePreview';

interface VisualEditorProps {
  projectId: string;
  doc: Document;
}

/**
 * Visual mode: a paper-like, block-based editing surface parsed from LaTeX.
 * Paragraphs, headings, abstract and list items are editable in place and
 * written back into the exact source range on blur. Complex environments
 * (figures, tables, equations, bibliography, unknown envs) stay source-only
 * and are never modified here.
 */
export function VisualEditor({ projectId, doc }: VisualEditorProps) {
  const { t } = useI18n();
  const documents = useProjectStore((state) => state.documents);
  const figures = useProjectStore((state) => state.figures);
  const tables = useProjectStore((state) => state.tables);
  const references = useProjectStore((state) => state.references);
  const updateDocument = useProjectStore((state) => state.updateDocument);
  const setEditorUi = useAppStore((state) => state.setEditorUi);

  const projectFigures = useMemo(() => figures.filter((figure) => figure.projectId === projectId), [figures, projectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === projectId), [tables, projectId]);
  const projectReferences = useMemo(() => references.filter((ref) => ref.projectId === projectId), [references, projectId]);
  const mainDoc = useMemo(() => findMainDocument(projectId, documents.filter((item) => item.projectId === projectId)), [documents, projectId]);
  const isMain = mainDoc?.id === doc.id;
  const isLatex = doc.language === 'latex';

  const parsed = useMemo(() => parseDocument(doc.content), [doc.content]);
  const orderedFigures = useMemo(() => orderProjectFigures(projectFigures, parsed), [projectFigures, parsed]);
  const orderedTables = useMemo(() => orderProjectTables(projectTables, parsed), [projectTables, parsed]);
  const ctxContent = isMain ? doc.content : mainDoc?.content ?? doc.content;
  const ctx = useMemo(
    () => buildVisualInlineContext(ctxContent, projectFigures, projectTables, projectReferences),
    [ctxContent, projectFigures, projectTables, projectReferences],
  );

  const switchToSource = useCallback(() => setEditorUi({ mode: 'source' }), [setEditorUi]);
  const openMain = useCallback(() => {
    if (mainDoc) openDocumentTab(projectId, mainDoc.id);
  }, [mainDoc, projectId]);

  const revealOffset = useCallback(
    (offset: number) => {
      const line = lineForOffset(doc.content, offset);
      setEditorUi({ mode: 'split' });
      emitSourceCommand({ kind: 'reveal-line', documentId: doc.id, line, column: 1, highlight: true });
    },
    [doc.content, doc.id, setEditorUi],
  );

  const commitBlock = useCallback(
    (innerStart: number, innerEnd: number, expectedRaw: string, nextRaw: string): boolean => {
      if (nextRaw === expectedRaw) return true;
      const latest = useProjectStore.getState().documents.find((item) => item.id === doc.id);
      const content = latest?.content ?? doc.content;
      if (content.slice(innerStart, innerEnd) !== expectedRaw) {
        toastError(t('editor.visual.editFailed'));
        return false;
      }
      const nextContent = content.slice(0, innerStart) + nextRaw + content.slice(innerEnd);
      updateDocument(doc.id, { content: nextContent });
      toastSuccess(t('editor.visual.editedToast', { name: doc.name }));
      return true;
    },
    [doc.content, doc.id, doc.name, t, updateDocument],
  );

  const renderEditable = useCallback(
    (
      key: string,
      tag: EditableTag,
      raw: string,
      innerStart: number,
      innerEnd: number,
      className: string,
      ariaLabel: string,
      placeholder: string,
      testId?: string,
    ) => (
      <EditableInline
        key={key}
        html={latexToHtml(raw, ctx)}
        raw={raw}
        tag={tag}
        className={className}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        testId={testId}
        onCommit={(next) => commitBlock(innerStart, innerEnd, raw, next)}
      />
    ),
    [commitBlock, ctx],
  );

  const renderSourceOnly = useCallback(
    (key: string, raw: string, start: number, title: string, note: string, testId?: string) => (
      <div key={key} className="vis-source-only" data-testid={testId}>
        <div className="vis-source-only-head">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="vis-source-only-title">{title}</span>
          <span className="vis-source-only-badge">{t('editor.visual.sourceOnly')}</span>
        </div>
        <p className="vis-source-only-note">{note}</p>
        <pre className="vis-source-pre">{raw}</pre>
        <div className="vis-block-actions">
          <button type="button" className="paper-btn" onClick={() => revealOffset(start)}>
            <PenLine className="h-3 w-3" aria-hidden="true" />
            {t('editor.visual.editInSource')}
          </button>
        </div>
      </div>
    ),
    [revealOffset, t],
  );

  const renderBlock = useCallback(
    (block: BodyBlock, index: number): ReactNode => {
      const key = 'block-' + index;
      if (block.kind === 'abstract') {
        return (
          <section key={key} className="vis-abstract">
            <div className="vis-abstract-head">{t('editor.paper.abstract')}</div>
            {renderEditable(
              key + '-text',
              'p',
              block.editableRaw,
              block.innerStart,
              block.innerEnd,
              'vis-editable vis-abstract-text',
              t('editor.visual.abstractAria'),
              t('editor.visual.abstractPlaceholder'),
              'visual-abstract',
            )}
          </section>
        );
      }
      if (block.kind === 'heading') {
        const editable = renderEditable(
          key + '-text',
          block.level === 1 ? 'h2' : 'h3',
          block.titleRaw,
          block.innerStart,
          block.innerEnd,
          cn('vis-editable', block.level === 1 ? 'vis-h1' : 'vis-h2'),
          t('editor.visual.headingAria'),
          t('editor.visual.headingPlaceholder'),
          'visual-heading-' + index,
        );
        return (
          <div key={key} className={cn('vis-heading-row', block.level === 2 && 'is-sub')}>
            {block.number ? <span className="vis-sec-num">{block.number}</span> : null}
            {editable}
          </div>
        );
      }
      if (block.kind === 'paragraph') {
        return renderEditable(
          key,
          'p',
          block.editableRaw,
          block.innerStart,
          block.innerEnd,
          'vis-editable vis-paragraph',
          t('editor.visual.paragraphAria'),
          t('editor.visual.paragraphPlaceholder'),
          'visual-paragraph-' + index,
        );
      }
      if (block.kind === 'itemize') {
        return (
          <ul key={key} className="vis-ul">
            {block.items.map((item, itemIndex) =>
              renderEditable(
                key + '-item-' + itemIndex,
                'li',
                item.raw,
                item.innerStart,
                item.innerEnd,
                'vis-editable vis-li',
                t('editor.visual.itemAria'),
                t('editor.visual.itemPlaceholder'),
              ),
            )}
          </ul>
        );
      }
      if (block.kind === 'equation') {
        return (
          <div key={key} className="vis-equation-block">
            <div className="vis-equation">
              <div className="vis-equation-math">
                <KatexSpan tex={block.tex} displayMode />
              </div>
              {block.number !== null ? <span className="vis-equation-num">({block.number})</span> : null}
            </div>
            <div className="vis-block-actions">
              <span className="vis-meta-chip">{t('editor.visual.equation')}</span>
              <button type="button" className="paper-btn" onClick={() => revealOffset(block.start)}>
                <PenLine className="h-3 w-3" aria-hidden="true" />
                {t('editor.visual.editInSource')}
              </button>
            </div>
          </div>
        );
      }
      if (block.kind === 'figure') {
        const matched = block.label ? orderedFigures.find((item) => item.figure.label === block.label) : undefined;
        if (!matched) {
          return renderSourceOnly(
            key,
            block.raw,
            block.start,
            t('editor.visual.figure'),
            t('editor.visual.figureMissing', { label: block.label ?? '—' }),
            'visual-figure-missing-' + index,
          );
        }
        return (
          <figure key={key} className="vis-figure" data-figure-id={matched.figure.id}>
            <div className="vis-figure-media">
              <FigureImage figure={matched.figure} imgClassName="vis-figure-img" />
            </div>
            <figcaption className="vis-figcaption">
              <span className="vis-fig-label">
                {t('editor.paper.figPrefix')} {matched.number}.
              </span>{' '}
              {matched.figure.caption || matched.figure.name}
            </figcaption>
            <div className="vis-block-actions">
              <span className="vis-meta-chip">{matched.figure.label}</span>
              <button
                type="button"
                className="paper-btn"
                onClick={() => openLayoutTab(projectId)}
                data-testid={'visual-open-layout-' + matched.figure.id}
              >
                <LayoutPanelTop className="h-3 w-3" aria-hidden="true" />
                {t('editor.visual.openLayout')}
              </button>
              <button type="button" className="paper-btn" onClick={() => revealOffset(block.start)}>
                <PenLine className="h-3 w-3" aria-hidden="true" />
                {t('editor.visual.editInSource')}
              </button>
            </div>
          </figure>
        );
      }
      if (block.kind === 'table') {
        const matched = block.label ? orderedTables.find((item) => item.table.label === block.label) : undefined;
        if (!matched) {
          return renderSourceOnly(
            key,
            block.raw,
            block.start,
            t('editor.visual.table'),
            t('editor.visual.tableMissing', { label: block.label ?? '—' }),
            'visual-table-missing-' + index,
          );
        }
        return (
          <div key={key} className="vis-table-block" data-table-id={matched.table.id}>
            <TablePreview table={matched.table} number={matched.number} variant="compact" showCaption />
            <div className="vis-block-actions">
              <span className="vis-meta-chip">{matched.table.label}</span>
              <button
                type="button"
                className="paper-btn"
                onClick={() => openTableTab(projectId, matched.table.id)}
                data-testid={'visual-open-table-' + matched.table.id}
              >
                <Table2 className="h-3 w-3" aria-hidden="true" />
                {t('editor.visual.openTable')}
              </button>
              <button type="button" className="paper-btn" onClick={() => revealOffset(block.start)}>
                <PenLine className="h-3 w-3" aria-hidden="true" />
                {t('editor.visual.editInSource')}
              </button>
            </div>
          </div>
        );
      }
      /* Unsupported environment / group / bibliography: kept untouched. */
      if (block.reason === 'bibliography') {
        return renderSourceOnly(
          key,
          block.raw,
          block.start,
          t('editor.visual.bibliography'),
          t('editor.visual.bibliographyNote'),
          'visual-source-only-' + index,
        );
      }
      return renderSourceOnly(
        key,
        block.raw,
        block.start,
        t('editor.visual.sourceOnlyTitle', { env: block.env ?? t('editor.visual.environment') }),
        t('editor.visual.sourceOnlyNote'),
        'visual-source-only-' + index,
      );
    },
    [openLayoutTab, openTableTab, orderedFigures, orderedTables, projectId, renderEditable, renderSourceOnly, revealOffset, t],
  );

  const hasEditableContent = Boolean(parsed.title || parsed.author || parsed.blocks.length);

  if (!isLatex) {
    return (
      <div data-testid="visual-editor" className="ed-visual flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        <div className="vis-note-bar">
          <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="vis-note-text">{t('editor.visual.note')}</span>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
          <EmptyState
            icon={Eye}
            title={t('editor.visual.unsupportedTitle')}
            description={t('editor.visual.unsupportedDesc', { name: doc.name, language: doc.language })}
            action={
              <>
                <Button size="sm" icon={FileCode2} onClick={switchToSource}>
                  {t('editor.visual.openSource')}
                </Button>
                {mainDoc && mainDoc.id !== doc.id ? (
                  <Button size="sm" variant="secondary" icon={FileText} onClick={openMain}>
                    {t('editor.visual.openMain')}
                  </Button>
                ) : null}
              </>
            }
            className="max-w-md"
          />
        </div>
      </div>
    );
  }

  return (
    <div data-testid="visual-editor" className="ed-visual flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
      <div className="vis-note-bar">
        <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <span className="vis-note-text">{t('editor.visual.note')}</span>
        <span className="vis-note-hint">{t('editor.visual.demoHint')}</span>
      </div>
      <div className="ed-visual-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="vis-sheet-wrap">
          <article className="vis-sheet paper-surface" aria-label={t('editor.visual.sheetAria', { name: doc.name })}>
            {!hasEditableContent ? (
              <div className="vis-empty">
                <EmptyState
                  icon={Eye}
                  title={t('editor.visual.noContent')}
                  description={t('editor.visual.noContentDesc')}
                  action={
                    <Button size="sm" icon={FileCode2} onClick={switchToSource}>
                      {t('editor.visual.openSource')}
                    </Button>
                  }
                />
              </div>
            ) : null}
            {parsed.title
              ? renderEditable(
                  'front-title',
                  'h1',
                  parsed.title.raw,
                  parsed.title.innerStart,
                  parsed.title.innerEnd,
                  'vis-editable vis-title',
                  t('editor.visual.titleAria'),
                  t('editor.visual.titlePlaceholder'),
                  'visual-title',
                )
              : null}
            {parsed.author
              ? renderEditable(
                  'front-authors',
                  'div',
                  parsed.author.raw,
                  parsed.author.innerStart,
                  parsed.author.innerEnd,
                  'vis-editable vis-authors',
                  t('editor.visual.authorsAria'),
                  t('editor.visual.authorsPlaceholder'),
                  'visual-authors',
                )
              : null}
            {parsed.date ? (
              <div className="vis-date" dangerouslySetInnerHTML={{ __html: latexToHtml(parsed.date.raw, ctx) }} />
            ) : null}
            {parsed.blocks.map((block, index) => renderBlock(block, index))}
          </article>
        </div>
      </div>
    </div>
  );
}
