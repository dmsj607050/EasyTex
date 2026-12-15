import { Info, Upload } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';

interface ImportPdfModalProps {
  open: boolean;
  onClose: () => void;
  onChoose: () => void;
}

/** Explains the local-PDF caveats before opening the file picker (used by the shell menu event). */
export function ImportPdfModal({ open, onClose, onChoose }: ImportPdfModalProps) {
  const { t } = useI18n();

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      icon={<Upload className="h-4 w-4" aria-hidden="true" />}
      title={t('literature.importModal.title')}
      description={t('literature.importModal.desc')}
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="lit-import-cancel" onClick={onClose}>
            {t('literature.importModal.cancel')}
          </Button>
          <Button variant="primary" size="sm" icon={Upload} data-testid="lit-import-choose" onClick={onChoose}>
            {t('literature.importModal.choose')}
          </Button>
        </>
      }
    >
      <div data-testid="lit-import-modal" className="space-y-2">
        {[t('literature.importModal.point1'), t('literature.importModal.point2'), t('literature.importModal.point3')].map(
          (line, index) => (
            <p key={index} className="flex items-start gap-2 text-[12px] leading-relaxed text-muted">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
              <span>{line}</span>
            </p>
          ),
        )}
      </div>
    </Modal>
  );
}
