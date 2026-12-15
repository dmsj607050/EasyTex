import { AlertTriangle, ListTree } from 'lucide-react';
import type { DocumentObjectMap } from '@shared/visualContracts';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import {
  columnLabel,
  objectDisplayName,
  resolvePomObject,
  safeTestId,
} from '@/lib/visual/intent';
import { ConfidenceDot, ObjectTypeIcon } from './visualUi';

export interface ObjectPickerProps {
  map: DocumentObjectMap;
  selectedObjectId: string | null;
  onSelect: (objectId: string) => void;
}

/** All figure/table floats in the POM, including unmapped ones (manual selection). */
export function ObjectPicker({ map, selectedObjectId, onSelect }: ObjectPickerProps) {
  const { t } = useI18n();
  const objects = map.objects ?? [];
  const mappedCount = objects.filter((item) => item.mapped).length;
  if (objects.length === 0) {
    return (
      <div className="vis-section" data-testid="layout-object-list">
        <div className="vis-section-head">
          <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
          {t('visual.inspector.objects')}
        </div>
        <div className="vis-section-body">
          <p className="vis-hint" data-testid="layout-object-list-empty">{t('visual.inspector.objectsEmpty')}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="vis-section" data-testid="layout-object-list" data-mapped-count={mappedCount} data-total-count={objects.length}>
      <div className="vis-section-head">
        <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
        {t('visual.inspector.objects')}
        <span className="vis-section-meta">{t('visual.inspector.objectsCount', { mapped: mappedCount, total: objects.length })}</span>
      </div>
      <div className="vis-object-list" role="listbox" aria-label={t('visual.inspector.objects')}>
        {objects.map((item) => {
          const pom = resolvePomObject(map, item);
          const active = item.objectId === selectedObjectId;
          const name = objectDisplayName(item, pom, t);
          const caption = (pom?.caption?.plain ?? item.captionText ?? '').trim();
          return (
            <button
              key={item.objectId}
              type="button"
              role="option"
              aria-selected={active}
              data-testid={'layout-object-item-' + safeTestId(item.objectId)}
              data-object-id={item.objectId}
              data-mapped={item.mapped ? 'true' : 'false'}
              data-selected={active ? 'true' : 'false'}
              onClick={() => onSelect(item.objectId)}
              className={cn('vis-object-item', active && 'is-active', !item.mapped && 'is-unmapped')}
              title={caption || name}
            >
              <span className="vis-object-icon">
                <ObjectTypeIcon type={item.type} />
              </span>
              <span className="vis-object-main">
                <span className="vis-object-name">
                  <span>{name}</span>
                  {!item.mapped ? <AlertTriangle className="h-3 w-3 shrink-0 text-warn" aria-hidden="true" /> : null}
                </span>
                <span className="vis-object-caption">
                  {item.mapped
                    ? t('visual.inspector.objectPageShort', { page: item.page }) + ' · ' + columnLabel(item.column, t) + (caption ? ' · ' + caption : '')
                    : t('visual.inspector.objectUnmapped') + (caption ? ' · ' + caption : '')}
                </span>
              </span>
              <span className="vis-object-meta">
                <ConfidenceDot confidence={item.confidence} mapped={item.mapped} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
