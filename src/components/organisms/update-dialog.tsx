import { Show } from '@jellybrick/react-solid-flow';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/atoms/button';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/molecules/alert-dialog';
import { DialogFooter } from '@/components/molecules/dialog';
import { latestVersion, refreshAppCache } from '@/lib/deployment';
import { dismissedVersion, dismissVersion, isExporting, useStudio } from '@/studio/store';

const current = Number(import.meta.env.VITE_DEPLOYMENT_VERSION);

export const UpdateDialog = () => {
  const { t } = useTranslation();
  const [latest, setLatest] = useState(current);
  const [dismissed, setDismissed] = useState(dismissedVersion);
  const [reloading, setReloading] = useState(false);
  const busy = useStudio((state) =>
    Boolean(
      state.exportProgress ||
      state.confirmLongExport ||
      state.loadProgress ||
      state.dialog ||
      state.consentOpen,
    ),
  );
  const hasClips = useStudio((state) => state.folderGroups.length > 0);

  useEffect(() => {
    if (!Number.isSafeInteger(current) || current <= 0) return;
    let active = true;
    let checking = false;
    const check = () => {
      if (document.hidden || checking) return;
      checking = true;
      latestVersion(current)
        .then((version) => {
          checking = false;
          if (!active) return;
          setLatest(version);
          const saved = dismissedVersion();
          setDismissed((previous) => Math.max(previous, saved));
        })
        .catch(reportError);
    };
    check();
    const timer = window.setInterval(check, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  const reload = async () => {
    setReloading(true);
    await refreshAppCache();
    if (!isExporting()) window.location.reload();
    else setReloading(false);
  };

  return (
    <AlertDialog
      open={!busy && latest > current && latest > dismissed}
      onOpenChange={(open) => {
        if (open || reloading) return;
        dismissVersion(latest);
        setDismissed(latest);
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>{t('update_title')}</AlertDialogTitle>
        <AlertDialogDescription>
          {t('update_message')}
          <Show when={hasClips}>
            <br />
            {t('section_reload_warning')}
          </Show>
        </AlertDialogDescription>
        <DialogFooter>
          <AlertDialogClose disabled={reloading} render={<Button variant="tonal" />}>
            {t('update_later')}
          </AlertDialogClose>
          <Button
            disabled={reloading}
            onClick={() => {
              reload().catch(reportError);
            }}
          >
            {t('btn_reload')}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
