import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, Download, Eye, FileText, LoaderCircle, RotateCcw, X } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { readProjectAssetBlob } from '@/lib/projectFiles';
import { mimeFromPath } from '@shared/fileTypes';
import type { ProjectFileAsset } from '@/types';
import { markDialog } from './dialogTestId';
import { fileNameOf, formatFileSize } from './model';

/* ============================================================
 * Asset preview modal for binary project files (images / SVG /
 * PDF). Loads bytes through the project file bridge, builds an
 * object URL (always revoked on close/change) and offers download.
 * ============================================================ */

export interface AssetPreviewModalProps {
  asset: ProjectFileAsset | null;
  projectId: string;
  onClose: () => void;
}

export function AssetPreviewModal({ asset, projectId, onClose }: AssetPreviewModalProps) {
  const { t } = useI18n();
  const assetPath = asset?.path ?? '';
  const assetKind = asset?.kind ?? '';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!asset) {
      setLoading(false);
      setError(null);
      setUrl(null);
      setImgError(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setError(null);
    setUrl(null);
    setImgError(false);
    void (async () => {
      try {
        const blob = await readProjectAssetBlob(projectId, asset.path);
        if (cancelled) return;
        const expected = mimeFromPath(asset.path);
        const blobType = blob.type && blob.type !== 'application/octet-stream' ? blob.type : '';
        const type = blobType || expected || 'application/octet-stream';
        const typedBlob = blob.type === type ? blob : new Blob([blob], { type });
        objectUrl = URL.createObjectURL(typedBlob);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
          return;
        }
        setUrl(objectUrl);
        setLoading(false);
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : String(loadError ?? ''));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetPath, assetKind, projectId, reloadKey]);

  const handleClose = useCallback(() => onClose(), [onClose]);
  const handleRetry = useCallback(() => {
    setImgError(false);
    setReloadKey((value) => value + 1);
  }, []);

  const handleDownload = useCallback(() => {
    if (!url || !asset) return;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileNameOf(asset.path);
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }, [url, asset]);

  const kindLabel =
    assetKind === 'pdf'
      ? t('files.preview.kind.pdf', undefined, 'PDF')
      : assetKind === 'svg'
        ? t('files.preview.kind.svg', undefined, 'SVG')
        : t('files.preview.kind.image', undefined, 'Image');

  const description = asset
    ? asset.path + ' · ' + kindLabel + ' · ' + formatFileSize(asset.size)
    : undefined;
  const name = asset ? fileNameOf(asset.path) : t('files.preview.title', undefined, 'Asset preview');
  const failed = Boolean(error) || imgError;

  return (
    <Modal
      open={Boolean(asset)}
      onClose={handleClose}
      title={name}
      description={description}
      icon={<Eye className="h-4 w-4" aria-hidden="true" />}
      size="xl"
      className="fe-preview-dialog"
      bodyClassName="fe-preview-body"
      footer={
        <>
          <Button variant="secondary" size="sm" icon={X} data-testid="asset-preview-close" onClick={handleClose}>
            {t('files.preview.close', undefined, 'Close')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Download}
            data-testid="asset-preview-download"
            onClick={handleDownload}
            disabled={!url || loading || failed}
          >
            {t('files.preview.download', undefined, 'Download')}
          </Button>
        </>
      }
    >
      <div ref={markDialog('asset-preview-modal')} className="fe-preview" data-kind={assetKind}>
        {loading ? (
          <div className="fe-preview-state" data-testid="asset-preview-loading">
            <LoaderCircle className="h-5 w-5 animate-spin-slow text-accent" aria-hidden="true" />
            <span>{t('files.preview.loading', undefined, 'Loading preview…')}</span>
          </div>
        ) : failed ? (
          <div className="fe-preview-state is-error" role="alert" data-testid="asset-preview-error">
            <CircleAlert className="h-5 w-5 text-danger" aria-hidden="true" />
            <div className="fe-preview-error-title">{t('files.preview.failed', undefined, 'Could not load preview')}</div>
            <div className="fe-preview-error-detail">
              {imgError
                ? t('files.preview.decodeFailed', undefined, 'Could not decode the image; the file may be corrupted.')
                : error}
            </div>
            <Button variant="secondary" size="xs" icon={RotateCcw} data-testid="asset-preview-retry" onClick={handleRetry}>
              {t('files.preview.retry', undefined, 'Retry')}
            </Button>
          </div>
        ) : url && asset ? (
          assetKind === 'pdf' ? (
            <div className="fe-preview-pdf-wrap">
              <div className="fe-preview-note">
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('files.preview.pdfHint', undefined, 'PDF is rendered by the browser built-in viewer.')}</span>
              </div>
              <iframe
                data-testid="asset-preview-frame"
                className="fe-preview-frame"
                src={url}
                title={name}
              />
            </div>
          ) : (
            <div className="fe-preview-media">
              <img
                data-testid="asset-preview-image"
                className="fe-preview-img"
                src={url}
                alt={name}
                onError={() => setImgError(true)}
              />
            </div>
          )
        ) : null}
      </div>
    </Modal>
  );
}
