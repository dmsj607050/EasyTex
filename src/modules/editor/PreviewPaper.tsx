import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { FigureImage } from './FigureImage';
import { KatexSpan } from './KatexSpan';
import { TablePreview } from './TablePreview';
import type { PreviewModel, ReferenceEntry, SectionView, ZoneItem } from './pdfModel';

function PaperFigure({ item }: { item: Extract<ZoneItem, { kind: 'figure' }> }) {
  const { t } = useI18n();
  const doubleSpan = item.layout.span === 'double';
  const cellClass = doubleSpan ? 'is-double' : item.layout.column === 'right' ? 'is-right' : 'is-left';
  return (
    <div className={cn('pdf-cell', cellClass)}>
      <figure
        className={cn('pdf-figure', doubleSpan ? 'is-double' : 'is-single')}
        style={{ width: item.layout.widthPct + '%' }}
        data-figure-id={item.figure.id}
        data-figure-number={item.number}
        data-span={item.layout.span}
        data-slot={item.layout.slot}
      >
        <div className="pdf-figure-media">
          <FigureImage figure={item.figure} imgClassName="pdf-figure-img" />
        </div>
        <figcaption className="pdf-fig-caption">
          <span className="pdf-caption-label">
            {t('editor.paper.figPrefix')} {item.number}.
          </span>{' '}
          {item.figure.caption || item.figure.name}
        </figcaption>
      </figure>
    </div>
  );
}

function PaperTable({ item }: { item: Extract<ZoneItem, { kind: 'table' }> }) {
  return (
    <div className={cn('pdf-cell', item.span === 'double' ? 'is-double' : 'is-left')}>
      <div className="pdf-table-block">
        <TablePreview table={item.table} number={item.number} variant="paper" showCaption showNote />
      </div>
    </div>
  );
}

function PaperZone({ items, side }: { items: ZoneItem[]; side: 'top' | 'middle' | 'bottom' }) {
  if (!items.length) return null;
  return (
    <div className={cn('pdf-zone', 'pdf-zone-' + side)} data-zone={side}>
      <div className="pdf-zone-grid">
        {items.map((item) =>
          item.kind === 'table' ? (
            <PaperTable key={'table-' + item.table.id} item={item} />
          ) : (
            <PaperFigure key={'figure-' + item.figure.id} item={item} />
          ),
        )}
      </div>
    </div>
  );
}

function PaperSections({ sections }: { sections: SectionView[] }) {
  if (!sections.length) return null;
  return (
    <div className="pdf-columns">
      {sections.map((section) => (
        <section key={section.key} className="pdf-section">
          <h2 className="pdf-h1">
            {section.number ? <span className="pdf-sec-num">{section.number}</span> : null}
            <span dangerouslySetInnerHTML={{ __html: section.titleHtml }} />
          </h2>
          {section.entries.map((entry, index) => {
            if (entry.kind === 'subsection') {
              return (
                <h3 key={'sub-' + index} className="pdf-h2">
                  {entry.number ? <span className="pdf-sec-num">{entry.number}</span> : null}
                  <span dangerouslySetInnerHTML={{ __html: entry.titleHtml }} />
                </h3>
              );
            }
            if (entry.kind === 'paragraph') {
              return <p key={'p-' + index} className="pdf-p" dangerouslySetInnerHTML={{ __html: entry.html }} />;
            }
            if (entry.kind === 'itemize') {
              return (
                <ul key={'list-' + index} className="pdf-ul">
                  {entry.items.map((item, itemIndex) => (
                    <li key={itemIndex} dangerouslySetInnerHTML={{ __html: item }} />
                  ))}
                </ul>
              );
            }
            return (
              <div key={'eq-' + index} className="pdf-eq" data-equation-number={entry.number ?? undefined}>
                <div className="pdf-eq-math">
                  <KatexSpan tex={entry.tex} displayMode />
                </div>
                {entry.number !== null ? <span className="pdf-eq-num">({entry.number})</span> : null}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function PaperReferences({ references }: { references: ReferenceEntry[] }) {
  const { t } = useI18n();
  if (!references.length) return null;
  return (
    <section className="pdf-references" data-testid="pdf-references">
      <h2 className="pdf-h1">{t('editor.paper.references')}</h2>
      <ol className="pdf-ref-list">
        {references.map((reference) => (
          <li key={reference.number} className="pdf-ref-item">
            <span className="pdf-ref-num">[{reference.number}]</span>
            <span className="pdf-ref-text">{reference.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PaperFrontMatter({ model }: { model: PreviewModel }) {
  const { t } = useI18n();
  const hasFront = Boolean(model.titleHtml || model.authorLines.length || model.dateHtml || model.abstractHtml);
  if (!hasFront) return null;
  return (
    <header className="pdf-front">
      <h1 className="pdf-title" dangerouslySetInnerHTML={{ __html: model.titleHtml || t('editor.preview.untitled') }} />
      {model.authorLines.length ? (
        <div className="pdf-authors">
          {model.authorLines.map((line, index) => (
            <div
              key={index}
              className={line.small ? 'pdf-affiliation' : 'pdf-author-line'}
              dangerouslySetInnerHTML={{ __html: line.html }}
            />
          ))}
        </div>
      ) : null}
      {model.dateHtml ? <div className="pdf-date" dangerouslySetInnerHTML={{ __html: model.dateHtml }} /> : null}
      {model.abstractHtml ? (
        <div className="pdf-abstract">
          <div className="pdf-abstract-head">{t('editor.paper.abstract')}</div>
          <p dangerouslySetInnerHTML={{ __html: model.abstractHtml }} />
        </div>
      ) : null}
      {model.keywordsHtml ? <p className="pdf-keywords" dangerouslySetInnerHTML={{ __html: model.keywordsHtml }} /> : null}
    </header>
  );
}

function pageHasBodyContent(page: PreviewModel['page1'] | PreviewModel['page2']): boolean {
  return Boolean(
    page.top.length ||
      page.middle.length ||
      page.bottom.length ||
      page.upper.length ||
      page.lower.length,
  );
}

interface PreviewPaperProps {
  model: PreviewModel;
  page: 1 | 2;
}

/** The inside of one A4-ish demo page (page 1 = front matter + body, page 2 = figures, experiments, references). */
export function PreviewPaper({ model, page }: PreviewPaperProps) {
  const { t } = useI18n();
  if (page === 1) {
    const body = model.page1;
    const hasAnything = Boolean(
      model.titleHtml || model.authorLines.length || model.abstractHtml || pageHasBodyContent(body),
    );
    return (
      <div className="pdf-page-content">
        <PaperFrontMatter model={model} />
        {!hasAnything ? <div className="pdf-empty-note">{t('editor.preview.emptyPaper')}</div> : null}
        <PaperZone items={body.top} side="top" />
        <PaperSections sections={body.upper} />
        <PaperZone items={body.middle} side="middle" />
        <PaperSections sections={body.lower} />
        <PaperZone items={body.bottom} side="bottom" />
      </div>
    );
  }

  const body = model.page2;
  const hasPageTwo = pageHasBodyContent(body) || model.references.length > 0;
  return (
    <div className="pdf-page-content">
      {hasPageTwo ? null : <div className="pdf-empty-note">{t('editor.preview.emptyPage2')}</div>}
      <PaperZone items={body.top} side="top" />
      <PaperSections sections={body.upper} />
      <PaperZone items={body.middle} side="middle" />
      <PaperSections sections={body.lower} />
      <PaperZone items={body.bottom} side="bottom" />
      <PaperReferences references={model.references} />
    </div>
  );
}
