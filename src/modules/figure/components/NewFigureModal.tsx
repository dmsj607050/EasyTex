import type { LucideIcon } from 'lucide-react';
import { BarChart3, ChartLine, ChartScatter, Info, LayoutGrid, Plus } from 'lucide-react';
import type { ChartConfig } from '@/types';
import { useI18n } from '@/i18n';
import { Button, Modal } from '@/components/ui';

interface ChartOption {
  type: ChartConfig['chartType'];
  icon: LucideIcon;
  titleKey: string;
  descKey: string;
  testId: string;
}

const OPTIONS: ChartOption[] = [
  { type: 'bar', icon: BarChart3, titleKey: 'figure.type.bar', descKey: 'figure.builder.createBarDesc', testId: 'figure-new-bar' },
  { type: 'line', icon: ChartLine, titleKey: 'figure.type.line', descKey: 'figure.builder.createLineDesc', testId: 'figure-new-line' },
  { type: 'scatter', icon: ChartScatter, titleKey: 'figure.type.scatter', descKey: 'figure.builder.createScatterDesc', testId: 'figure-new-scatter' },
  { type: 'multi', icon: LayoutGrid, titleKey: 'figure.type.multi', descKey: 'figure.builder.createMultiDesc', testId: 'figure-new-multi' },
];

export function NewFigureModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (type: ChartConfig['chartType']) => void;
}) {
  const { t } = useI18n();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('figure.builder.newTitle')}
      description={t('figure.builder.newDesc')}
      icon={<BarChart3 className="h-4 w-4" aria-hidden="true" />}
      size="lg"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} data-testid="figure-new-cancel">
            {t('figure.common.cancel')}
          </Button>
        </>
      }
    >
      <div data-testid="figure-new-chart-modal" className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.type}
                type="button"
                data-testid={option.testId}
                onClick={() => {
                  onPick(option.type);
                  onClose();
                }}
                className="group flex items-start gap-3 rounded-lg border border-line bg-surface-2/50 p-3 text-left transition-colors hover:border-accent-line hover:bg-accent-soft/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-accent transition-colors group-hover:border-accent-line group-hover:bg-accent-soft">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-ink">{t(option.titleKey)}</span>
                    <Plus className="h-3.5 w-3.5 shrink-0 text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
                  </span>
                  <span className="mt-1 block text-[11px] leading-relaxed text-muted">{t(option.descKey)}</span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="flex items-start gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[10.5px] leading-relaxed text-muted">
          <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          <span>{t('figure.builder.sampleNote')}</span>
        </p>
      </div>
    </Modal>
  );
}
