import { ErrorBoundary, Show } from '@jellybrick/react-solid-flow';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/atoms/button';
import { useStudio } from '@/studio/store';

import type { ReactNode } from 'react';

const SectionFailure = ({ error, reset }: { error: unknown; reset: () => void }) => {
  const { t } = useTranslation();
  const hasClips = useStudio((state) => state.folderGroups.length > 0);
  const exporting = useStudio((state) => state.exportProgress !== null);
  // React.lazy retains rejected imports even after an error boundary reset.
  const failedImport =
    error instanceof Error &&
    /dynamically imported module|dynamic module|importing a module script|loading chunk|preload css/i.test(
      error.message,
    );
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 p-4 text-subtitle text-muted-foreground"
    >
      <p>{t('section_failed')}</p>
      <Show when={hasClips}>
        <p>{t('section_reload_warning')}</p>
      </Show>
      <div className="flex flex-wrap gap-2">
        <Show when={!failedImport}>
          <Button variant="tonal" size="sm" onClick={reset}>
            {t('btn_retry')}
          </Button>
        </Show>
        <Button variant="default" disabled={exporting} onClick={() => window.location.reload()}>
          {t('btn_reload')}
        </Button>
      </div>
    </div>
  );
};

export const SectionBoundary = ({
  children,
  pending,
}: {
  children: ReactNode;
  pending?: ReactNode;
}) => {
  return (
    <ErrorBoundary
      onCatch={(error) => console.error(error)}
      fallback={(error, reset) => <SectionFailure error={error} reset={reset} />}
    >
      <Suspense fallback={pending}>{children}</Suspense>
    </ErrorBoundary>
  );
};
