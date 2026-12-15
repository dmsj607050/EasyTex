import { Component, type ErrorInfo, type ReactNode } from 'react';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useAiStore } from '@/store/useAiStore';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui';

function ErrorFallback({ error, onReload, onReset }: { error: Error | null; onReload: () => void; onReset: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex h-full w-full items-center justify-center bg-center p-6" data-testid="error-boundary">
      <div className="w-full max-w-[460px] rounded-xl border border-danger/30 bg-surface p-5 shadow-[var(--shadow-md)]">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-danger/30 bg-danger-soft text-danger">
          <CircleAlert className="h-4.5 w-4.5" aria-hidden="true" />
        </div>
        <h2 className="mt-3 text-[15px] font-semibold text-ink">{t('error.boundaryTitle')}</h2>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{t('error.boundaryDesc')}</p>
        {error?.message ? (
          <pre className="mono mt-3 max-h-24 overflow-auto rounded-md border border-line bg-panel p-2 text-[10.5px] leading-relaxed text-danger">{error.message}</pre>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" size="sm" icon={RotateCcw} onClick={onReload}>{t('error.reload')}</Button>
          <Button variant="outline" size="sm" onClick={onReset}>{t('error.resetDemo')}</Button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[EasyTex] Module error:', error, info);
  }

  componentDidUpdate(prevProps: Props) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorFallback
          error={this.state.error}
          onReload={() => {
            this.setState({ error: null });
          }}
          onReset={() => {
            useProjectStore.getState().resetDemo();
            useAppStore.getState().resetAppState();
            useAiStore.getState().reset();
            this.setState({ error: null });
            window.location.reload();
          }}
        />
      );
    }
    return this.props.children;
  }
}
