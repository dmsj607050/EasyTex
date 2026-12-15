import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useI18n } from '@/i18n';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { copyText } from './utils';

/** Observe an element's rendered width so the master-detail split can adapt to the centre column. */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.getBoundingClientRect().width);
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

/** Copy text with a clipboard fallback and localized toast feedback. */
export function useCopyAction() {
  const { t } = useI18n();
  return useCallback(
    async (text: string, successTitleKey: string, successDesc?: string): Promise<boolean> => {
      const ok = await copyText(text);
      if (ok) toastSuccess(t(successTitleKey), successDesc);
      else toastError(t('literature.toast.copyFailed'), t('literature.toast.copyFailedDesc'));
      return ok;
    },
    [t],
  );
}
