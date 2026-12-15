import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Copy, CornerDownLeft, Info, Languages } from 'lucide-react';
import { Badge, Button, EmptyState, Modal } from '@/components/ui';
import type { Document, Term } from '@/types';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastInfo, toastSuccess, toastWarning } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { copyToClipboard, truncateText } from './editorUtils';
import { latexToPlainText } from './latexInline';
import { buildPreviewModel } from './pdfModel';
import { findCuratedDraft } from './bilingualDrafts';

interface BilingualModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  mainDoc: Document | null;
  /** Called with the edited English prose; the workspace escapes and inserts it. */
  onInsertEnglish: (english: string) => void;
}

function termStatusKey(status: Term['status']): string {
  if (status === 'approved') return 'editor.bilingual.termStatus.approved';
  if (status === 'pending') return 'editor.bilingual.termStatus.pending';
  return 'editor.bilingual.termStatus.needs_review';
}

function termStatusVariant(status: Term['status']): 'ok' | 'warn' | 'danger' {
  if (status === 'approved') return 'ok';
  if (status === 'pending') return 'warn';
  return 'danger';
}

/**
 * Wide bilingual writing modal: paragraph selector from main.tex, curated
 * Chinese draft (or free-form draft), editable English loaded from the live
 * paper paragraph, and clickable term hints from the project term bank.
 * Demo mode: no translation model is called.
 */
export function BilingualModal({ open, onClose, projectId, mainDoc, onInsertEnglish }: BilingualModalProps) {
  const { t } = useI18n();
  const documents = useProjectStore((state) => state.documents);
  const figures = useProjectStore((state) => state.figures);
  const tables = useProjectStore((state) => state.tables);
  const references = useProjectStore((state) => state.references);
  const terms = useProjectStore((state) => state.terms);

  const [selectedId, setSelectedId] = useState('');
  const [zhDrafts, setZhDrafts] = useState<Record<string, string>>({});
  const [enDrafts, setEnDrafts] = useState<Record<string, string>>({});

  const projectFigures = useMemo(() => figures.filter((figure) => figure.projectId === projectId), [figures, projectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === projectId), [tables, projectId]);
  const projectReferences = useMemo(() => references.filter((ref) => ref.projectId === projectId), [references, projectId]);
  const projectTerms = useMemo(() => terms.filter((term) => term.projectId === projectId), [terms, projectId]);
  const mainContent = useMemo(() => {
    if (mainDoc) return mainDoc.content;
    const fallback = documents.find((doc) => doc.projectId === projectId && doc.path === 'main.tex');
    return fallback?.content ?? '';
  }, [documents, mainDoc, projectId]);

  const model = useMemo(
    () =>
      buildPreviewModel({
        mainContent,
        figures: projectFigures,
        tables: projectTables,
        references: projectReferences,
      }),
    [mainContent, projectFigures, projectTables, projectReferences],
  );

  const items = useMemo(
    () =>
      model.paragraphs.map((paragraph) => ({
        ...paragraph,
        clean: latexToPlainText(paragraph.raw, { citeNumber: model.citeNumber, refLabel: model.refLabel }),
      })),
    [model],
  );

  /* Reset selection and drafts each time the modal opens. */
  useEffect(() => {
    if (!open) return;
    setZhDrafts({});
    setEnDrafts({});
    setSelectedId(items[0]?.id ?? '');
  }, [open]);

  /* Keep the selection valid if main.tex changes while the modal is open. */
  useEffect(() => {
    if (!open) return;
    if (items.length === 0) {
      if (selectedId !== '') setSelectedId('');
      return;
    }
    if (!items.some((item) => item.id === selectedId)) setSelectedId(items[0].id);
  }, [items, open, selectedId]);

  const selected = items.find((item) => item.id === selectedId) ?? items[0] ?? null;
  const curated = selected ? findCuratedDraft(projectId, selected) : undefined;
  const zhIsCustom = selected ? Object.prototype.hasOwnProperty.call(zhDrafts, selected.id) : false;
  const enIsCustom = selected ? Object.prototype.hasOwnProperty.call(enDrafts, selected.id) : false;
  const zhValue = selected ? (zhIsCustom ? zhDrafts[selected.id] ?? '' : curated?.zh ?? '') : '';
  const enValue = selected ? (enIsCustom ? enDrafts[selected.id] ?? '' : selected.clean) : '';

  const detectedTerms = useMemo(() => {
    if (!selected) return [] as Term[];
    const haystack = selected.raw.toLowerCase();
    const cleanHaystack = selected.clean.toLowerCase();
    return projectTerms.filter((term) => {
      const en = term.en.trim().toLowerCase();
      if (!en) return false;
      if (haystack.includes(en) || cleanHaystack.includes(en)) return true;
      const abbr = (term.abbr ?? '').trim().toLowerCase();
      if (abbr && abbr !== '—' && abbr.length >= 2) {
        const pattern = new RegExp('(^|[^a-z0-9])' + abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)');
        if (pattern.test(cleanHaystack) || pattern.test(haystack)) return true;
      }
      return false;
    });
  }, [projectTerms, selected]);

  const termList = useMemo(() => {
    const detectedIds = new Set(detectedTerms.map((term) => term.id));
    const rest = projectTerms.filter((term) => !detectedIds.has(term.id));
    return [...detectedTerms, ...rest];
  }, [detectedTerms, projectTerms]);

  const updateZh = useCallback((value: string) => {
    if (!selected) return;
    setZhDrafts((previous) => ({ ...previous, [selected.id]: value }));
  }, [selected]);

  const updateEn = useCallback((value: string) => {
    if (!selected) return;
    setEnDrafts((previous) => ({ ...previous, [selected.id]: value }));
  }, [selected]);

  const copyText = useCallback(
    async (text: string, toastKey: string) => {
      if (!text.trim()) {
        toastInfo(t('editor.bilingual.copyEmpty'));
        return;
      }
      const ok = await copyToClipboard(text);
      if (ok) toastSuccess(t(toastKey));
      else toastError(t('editor.toast.copyFailed'));
    },
    [t],
  );

  const handleInsert = useCallback(() => {
    if (!mainDoc) return;
    if (!enValue.trim()) {
      toastWarning(t('editor.bilingual.insertEmpty'));
      return;
    }
    onInsertEnglish(enValue.trim());
  }, [enValue, mainDoc, onInsertEnglish, t]);

  const handleEnKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      handleInsert();
    }
  };

  const handleTermCopy = useCallback(
    async (term: Term) => {
      const pair = term.zh + ' / ' + term.en;
      const ok = await copyToClipboard(pair);
      if (ok) toastSuccess(t('editor.bilingual.termCopied'), pair);
      else toastError(t('editor.toast.copyFailed'));
    },
    [t],
  );

  const zhBadge = zhIsCustom
    ? { key: 'editor.bilingual.customBadge', variant: 'accent' as const }
    : curated
      ? { key: 'editor.bilingual.curatedBadge', variant: 'info' as const }
      : { key: 'editor.bilingual.genericBadge', variant: 'neutral' as const };

  const hasParagraphs = items.length > 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="2xl"
      icon={<Languages className="h-4 w-4" aria-hidden="true" />}
      title={t('editor.bilingual.title')}
      description={t('editor.bilingual.description')}
      bodyClassName="bilingual-modal-body"
      footer={
        <>
          <span className="mr-auto hidden text-[11px] text-muted md:inline">
            {mainDoc ? t('editor.bilingual.insertNote', { name: mainDoc.name }) : t('editor.bilingual.noTargetNote')}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={Copy}
            onClick={() => copyText(zhValue, 'editor.bilingual.copiedZh')}
            data-testid="bilingual-copy-zh"
          >
            {t('editor.bilingual.copyZh')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={Copy}
            onClick={() => copyText(enValue, 'editor.bilingual.copiedEn')}
            data-testid="bilingual-copy-en"
          >
            {t('editor.bilingual.copyEn')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={CornerDownLeft}
            disabled={!mainDoc}
            onClick={handleInsert}
            title={mainDoc ? t('editor.bilingual.insertEnTitle') : t('editor.bilingual.noTargetNote')}
            data-testid="bilingual-insert"
          >
            {t('editor.bilingual.insertEn')}
          </Button>
        </>
      }
    >
      <div data-testid="bilingual-modal">
        <div className="bilingual-demo-notice" role="note">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('editor.bilingual.demoNotice')}</span>
        </div>

        {!hasParagraphs ? (
          <EmptyState
            icon={Languages}
            title={t('editor.bilingual.noParagraphs')}
            description={t('editor.bilingual.noParagraphsDesc')}
            className="mt-4"
          />
        ) : (
          <div className="bilingual-grid">
            <aside className="bilingual-col bilingual-paras" aria-label={t('editor.bilingual.paragraphs')}>
              <div className="bilingual-col-head">
                <span className="ed-field-label">{t('editor.bilingual.paragraphs')}</span>
                <span className="bilingual-count">{items.length}</span>
              </div>
              <div className="bilingual-para-list" role="list">
                {items.map((paragraph, index) => {
                  const active = paragraph.id === selected?.id;
                  const primary =
                    paragraph.kind === 'abstract'
                      ? t('editor.bilingual.abstract')
                      : paragraph.subsectionTitle || paragraph.sectionTitle || t('editor.bilingual.sectionFallback');
                  const secondary =
                    paragraph.kind === 'abstract'
                      ? t('editor.bilingual.abstractSub')
                      : paragraph.subsectionTitle
                        ? paragraph.sectionTitle + ' · ' + t('editor.bilingual.paragraphIndex', { n: paragraph.index })
                        : t('editor.bilingual.paragraphIndex', { n: paragraph.index });
                  const draft = findCuratedDraft(projectId, paragraph);
                  return (
                    <button
                      key={paragraph.id}
                      type="button"
                      role="listitem"
                      aria-pressed={active}
                      className={cn('bilingual-para-item', active && 'is-active')}
                      onClick={() => setSelectedId(paragraph.id)}
                      data-testid={'bilingual-paragraph-' + index}
                    >
                      <span className="bilingual-para-top">
                        <span className="bilingual-para-primary">{primary}</span>
                        {draft ? <span className="bilingual-para-dot" title={t('editor.bilingual.curatedBadge')} aria-hidden="true" /> : null}
                      </span>
                      <span className="bilingual-para-secondary">{secondary}</span>
                      <span className="bilingual-para-snippet">{truncateText(paragraph.clean, 46) || '—'}</span>
                    </button>
                  );
                })}
              </div>
            </aside>

            <div className="bilingual-col bilingual-editors">
              <div className="bilingual-editor-panel">
                <div className="bilingual-panel-head">
                  <span className="ed-field-label">{t('editor.bilingual.zhTitle')}</span>
                  <Badge variant={zhBadge.variant} size="xs">
                    {t(zhBadge.key)}
                  </Badge>
                </div>
                <textarea
                  className="bilingual-textarea bilingual-zh-input"
                  value={zhValue}
                  onChange={(event) => updateZh(event.target.value)}
                  placeholder={t('editor.bilingual.zhPlaceholder')}
                  aria-label={t('editor.bilingual.zhTitle')}
                  rows={8}
                  spellCheck={false}
                  data-testid="bilingual-zh-input"
                />
              </div>

              <div className="bilingual-editor-panel">
                <div className="bilingual-panel-head">
                  <span className="ed-field-label">{t('editor.bilingual.enTitle')}</span>
                  <span className="bilingual-panel-sub">{t('editor.bilingual.sourceHint')}</span>
                </div>
                <textarea
                  className="bilingual-textarea bilingual-en-input"
                  value={enValue}
                  onChange={(event) => updateEn(event.target.value)}
                  placeholder={t('editor.bilingual.enPlaceholder')}
                  aria-label={t('editor.bilingual.enTitle')}
                  rows={8}
                  spellCheck
                  onKeyDown={handleEnKeyDown}
                  data-testid="bilingual-en-input"
                />
                <p className="bilingual-en-note">{t('editor.bilingual.editingNote')}</p>
              </div>
            </div>

            <aside className="bilingual-col bilingual-terms" aria-label={t('editor.bilingual.termsTitle')}>
              <div className="bilingual-col-head">
                <span className="ed-field-label">{t('editor.bilingual.termsTitle')}</span>
                <span className="bilingual-count">
                  {detectedTerms.length > 0
                    ? t('editor.bilingual.termsDetected', { n: detectedTerms.length })
                    : t('editor.bilingual.termsAll', { n: projectTerms.length })}
                </span>
              </div>
              {termList.length === 0 ? (
                <p className="bilingual-terms-empty">{t('editor.bilingual.noTerms')}</p>
              ) : (
                <div className="bilingual-term-list">
                  {termList.map((term) => {
                    const detected = detectedTerms.some((item) => item.id === term.id);
                    return (
                      <button
                        key={term.id}
                        type="button"
                        className={cn('bilingual-term', detected && 'is-detected')}
                        title={t('editor.bilingual.termCopyTitle', { zh: term.zh, en: term.en })}
                        onClick={() => handleTermCopy(term)}
                        data-testid={'bilingual-term-' + term.id}
                      >
                        <span className="bilingual-term-zh">
                          {term.zh}
                          {term.abbr && term.abbr !== '—' ? <span className="bilingual-term-abbr">{term.abbr}</span> : null}
                        </span>
                        <span className="bilingual-term-en">{term.en}</span>
                        <span className="bilingual-term-meta">
                          <Badge variant={termStatusVariant(term.status)} size="xs">
                            {t(termStatusKey(term.status))}
                          </Badge>
                          <Copy className="h-3 w-3 opacity-60" aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="bilingual-terms-note">
                <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t('editor.bilingual.termsNote')}</span>
              </p>
            </aside>
          </div>
        )}
      </div>
    </Modal>
  );
}
