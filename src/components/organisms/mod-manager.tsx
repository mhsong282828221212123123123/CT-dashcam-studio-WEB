import { For, Show } from '@jellybrick/react-solid-flow';
import { Blocks, Download, FileUp, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/atoms/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/molecules/dialog';
import { OptionSelect } from '@/components/molecules/option-select';
import { packMod, loadMod, retainFonts, type LoadedMod } from '@/core/mod/package';
import { OverlayRenderer, DEFAULT_RENDER_OPTIONS, type RenderOptions } from '@/core/renderer';
import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '@/core/sei-decoder';
import { listMods, readMod, updateMod, type InstalledMod } from '@/studio/mods';
import { useStudio } from '@/studio/store';

import { ModInspection } from './mod-inspection';

const sdk = import.meta.env.BASE_URL + 'mod-sdk/v1/';
const sample = 'Aurora.ctmod';
const demo = new RealTeslaSEIDecoder();
demo.hasSeiData = true;
for (let i = 0; i < 240; i++) {
  const sec = i / 20;
  const brake = sec > 9;
  demo.sortedKeys.push(i);
  demo.telemetryCache.set(i, {
    ...DEFAULT_TELEMETRY,
    speed_kmh: Math.round(115 * Math.sin((Math.PI * sec) / 12)),
    steering_deg: Math.sin(sec) * 75,
    accel_pct: brake ? 0 : 45 + 40 * Math.sin(sec),
    brake_pct: brake ? 100 : 0,
    brake_applied: brake,
    left_blinker: sec < 3,
    right_blinker: sec > 6 && sec < 9,
    ap_mode: sec < 3 || brake ? 'MANUAL' : sec < 6 ? 'AUTOPILOT' : 'FSD ACTIVE',
  });
}
const Preview = ({ mod }: { mod: LoadedMod }) => {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [layout, setLayout] = useState<RenderOptions['layout']>('front-focus');
  const [full, setFull] = useState(false);
  const [checking, setChecking] = useState(false);
  const [manual, setManual] = useState(false);
  const [sampleData, setSampleData] = useState({
    ...DEFAULT_TELEMETRY,
    speed_kmh: 80,
    accel_pct: 50,
  });
  const sliders = [
    { key: 'speed_kmh', label: t('chk_speed'), min: 0, max: 260 },
    { key: 'steering_deg', label: t('chk_steering'), min: -540, max: 540 },
    { key: 'accel_pct', label: 'ACC (%)', min: 0, max: 100 },
  ] as const;
  useEffect(() => {
    const release = retainFonts(mod);
    const options = { ...DEFAULT_RENDER_OPTIONS, layout, pillar_pip: false, mod };
    const start = performance.now();
    const tick = () => {
      const seconds = ((performance.now() - start) / 1000) % 12;
      if (canvas.current)
        OverlayRenderer.render(
          canvas.current,
          {},
          manual ? sampleData : demo.getFrameTelemetry(Math.floor(seconds * 20)),
          '2026-12-14 12:00:00',
          seconds,
          Math.floor(seconds * 20),
          20,
          options,
          manual ? null : demo,
        );
    };
    tick();
    const timer = setInterval(tick, 50);
    return () => {
      clearInterval(timer);
      release();
    };
  }, [layout, mod, manual, sampleData]);
  return (
    <>
      <button
        type="button"
        title={t('mod_zoom')}
        aria-label={t('mod_zoom')}
        onClick={() => setFull(!full)}
        className="block w-full cursor-zoom-in overflow-hidden rounded-lg bg-black"
      >
        <canvas
          width={1280}
          height={720}
          ref={canvas}
          className="block w-full object-cover object-bottom"
          style={{ aspectRatio: full ? '16/9' : '4/1', height: 'auto' }}
        />
      </button>
      <div className="flex items-center gap-3">
        <OptionSelect
          value={layout}
          onValueChange={setLayout}
          label={t('label_layout_short')}
          options={[
            { value: 'front-focus', label: t('layout_13') },
            { value: 'quad', label: t('layout_2x2') },
            { value: 'single', label: t('layout_single') },
          ]}
        />
        <Button size="sm" variant="tonal" onClick={() => setFull(!full)}>
          {t('mod_zoom')}
        </Button>
      </div>
      <details className="text-body" onToggle={(e) => setChecking(e.currentTarget.open)}>
        <summary data-qa-open="" className="cursor-pointer font-semibold">
          {t('mod_qa_title')}
        </summary>
        <Show when={checking}>
          <ModInspection mod={mod} layout={layout} full={full} />
        </Show>
      </details>
      <details onToggle={(e) => setManual(e.currentTarget.open)} className="text-body">
        <summary className="cursor-pointer">{t('mod_simulate')}</summary>
        <div className="grid gap-2 pt-3">
          <For each={sliders}>
            {(slider) => (
              <label key={slider.key} className="flex items-center justify-between gap-2">
                {slider.label} · {sampleData[slider.key]}
                <input
                  type="range"
                  className="w-1/2 appearance-auto"
                  min={slider.min}
                  max={slider.max}
                  value={sampleData[slider.key]}
                  onChange={(e) =>
                    setSampleData({ ...sampleData, [slider.key]: e.target.valueAsNumber })
                  }
                />
              </label>
            )}
          </For>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant={sampleData.left_blinker ? 'default' : 'tonal'}
              onClick={() =>
                setSampleData({ ...sampleData, left_blinker: !sampleData.left_blinker })
              }
            >
              ←
            </Button>
            <Button
              size="sm"
              variant={sampleData.right_blinker ? 'default' : 'tonal'}
              onClick={() =>
                setSampleData({ ...sampleData, right_blinker: !sampleData.right_blinker })
              }
            >
              →
            </Button>
            <Button
              size="sm"
              variant={sampleData.brake_applied ? 'default' : 'tonal'}
              onClick={() =>
                setSampleData({
                  ...sampleData,
                  brake_applied: !sampleData.brake_applied,
                  brake_pct: sampleData.brake_applied ? 0 : 100,
                })
              }
            >
              BRK
            </Button>
            <OptionSelect
              label={t('hud_drive_mode')}
              value={sampleData.ap_mode}
              onValueChange={(ap_mode) => setSampleData({ ...sampleData, ap_mode })}
              options={['MANUAL', 'TACC', 'AUTOPILOT', 'FSD ACTIVE'].map((value) => ({
                value,
                label: value,
              }))}
              className="w-auto"
            />
          </div>
        </div>
      </details>
    </>
  );
};

const download = (file: File) => {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};

const ManagerBody = ({ close }: { close: () => void }) => {
  const { t } = useTranslation();
  const active = useStudio((s) => s.options.mod);
  const [items, setItems] = useState<InstalledMod[]>([]);
  const [candidate, setCandidate] = useState(active);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const builtin = useStudio((s) => s.options.telemetryStyle === 'atomic');
  const [imported, setImported] = useState(builtin);
  const [source, setSource] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const report = (reason: unknown) =>
    setError(reason instanceof Error ? reason.message : String(reason));
  useEffect(() => {
    let live = true;
    listMods()
      .then((records) => {
        if (live) setItems(records);
      })
      .catch(report);
    return () => {
      live = false;
    };
  }, []);
  const run = (task: () => Promise<void>) => {
    if (busy) return;
    setError('');
    setBusy(true);
    task()
      .catch(report)
      .finally(() => setBusy(false))
      .catch(reportError);
  };
  const inspect = (read: () => Promise<LoadedMod>, fresh = true) =>
    run(async () => {
      setCandidate(undefined);
      const mod = await read();
      setCandidate(mod);
      setImported(fresh);
    });
  const example = (filename: string) =>
    inspect(async () => {
      const response = await fetch(sdk + filename);
      if (!response.ok) throw new Error(response.statusText);
      return loadMod(new File([await response.blob()], filename));
    });
  const selected = items.find((item) => item.id === candidate?.spec.manifest.id);
  const save = () =>
    run(async () => {
      if (!candidate) return;
      if (selected && imported && !window.confirm(t('mod_replace') + ' · ' + selected.name)) return;
      const file = await packMod(candidate);
      await updateMod(candidate.spec.manifest.id, selected, { ...candidate, file });
      close();
    });
  const remove = (item: InstalledMod) =>
    run(async () => {
      if (!window.confirm(t('mod_remove') + ' · ' + item.name + '?')) return;
      await updateMod(item.id, item);
      if (selected === item) setCandidate(undefined);
      setItems(items.filter((record) => record !== item));
    });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('mod_title')}</DialogTitle>
      </DialogHeader>
      <p className="text-body text-muted-foreground">{t('mod_help_intro')}</p>
      <details className="rounded-lg bg-muted p-3 text-body">
        <summary className="cursor-pointer font-semibold">{t('mod_help_title')}</summary>
        <ol className="mt-3 list-decimal space-y-3 pl-5 leading-relaxed">
          <li>
            {t('mod_help_attach')}
            <div className="flex flex-wrap items-center gap-3 text-body">
              <a className="text-primary underline" href={sdk + 'CT-MOD-AI-GUIDE.md'} download>
                {t('mod_guide')}
              </a>
              <a className="text-primary underline" href={sdk + 'Creator-Kit.zip'} download>
                {t('mod_kit')}
              </a>
            </div>
          </li>
          <li>
            {t('mod_help_ask')}
            <blockquote className="my-2 select-text rounded-lg bg-background p-3 whitespace-pre-line">
              {t('mod_help_prompt')}
            </blockquote>
            <Button
              size="sm"
              variant="tonal"
              onClick={() => {
                const message = t('mod_help_prompt');
                const fallback = () => {
                  setCopied(false);
                  prompt(t('mod_help_copy'), message);
                };
                if (!navigator.clipboard) return fallback();
                navigator.clipboard
                  .writeText(message)
                  .then(() => setCopied(true))
                  .catch(fallback);
              }}
            >
              <span aria-live="polite">{copied ? t('mod_help_copied') : t('mod_help_copy')}</span>
            </Button>
          </li>
          <li>{t('mod_help_load', { 0: '{', 1: '}' })}</li>
          <li>{t('mod_help_apply')}</li>
        </ol>
        <p className="mt-3">
          {t('mod_qa_title')} · {t('mod_qa_tip')}
        </p>
        <p className="mt-3 text-muted-foreground">{t('mod_help_backup')}</p>
      </details>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <input
          type="file"
          hidden
          ref={picker}
          accept=".ctmod,.json,.zip"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) inspect(() => loadMod(file));
          }}
        />
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-muted-foreground p-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const file = e.dataTransfer.files[0];
            if (file) inspect(() => loadMod(file));
          }}
        >
          <Button size="sm" onClick={() => picker.current?.click()}>
            <FileUp />
            {t('mod_import')}
          </Button>
          <Button size="sm" variant="tonal" onClick={() => example(sample)}>
            {t('mod_demo')}
          </Button>
          <Button size="sm" variant="tonal" onClick={() => example('Retro.ctmod')}>
            {t('mod_retro')}
          </Button>
          <span className="text-body text-muted-foreground">.ctmod / .json</span>
          <a className="text-body text-primary underline" href={sdk + sample} download>
            {t('mod_example')}
          </a>
        </div>
        <details className="text-body">
          <summary className="cursor-pointer">{t('mod_paste')}</summary>
          <textarea
            className="my-2 h-28 w-full rounded-lg bg-background p-3 font-mono"
            aria-label={t('mod_paste')}
            value={source}
            onChange={(e) => setSource(e.target.value)}
            maxLength={524288}
            spellCheck={false}
          />
          <Button
            size="sm"
            disabled={!source.trim()}
            onClick={() => inspect(() => loadMod(new File([source], 'custom.ctmod.json')))}
          >
            {t('mod_check')}
          </Button>
        </details>
        <Show when={error}>
          <div role="alert" className="rounded-lg bg-muted p-3 text-body">
            <strong>{t('mod_error')}</strong>
            <p>{t('mod_help_error')}</p>
            <pre className="my-2 max-h-32 overflow-auto whitespace-pre-wrap break-all select-text">
              {error}
            </pre>
            <Button
              size="sm"
              variant="tonal"
              onClick={() => {
                navigator.clipboard.writeText('CTMOD 1.0\n' + error).catch(report);
              }}
            >
              {t('mod_copy')}
            </Button>
          </div>
        </Show>
        <Show when={candidate}>
          {(mod) => (
            <>
              <div className="flex items-center justify-between gap-3">
                <strong className="truncate text-title">
                  {mod.spec.manifest.name} · {mod.spec.manifest.version}
                </strong>
                <label className="flex shrink-0 items-center gap-2 text-body">
                  {t('mod_color')}
                  <input
                    type="color"
                    className="h-7 w-10 cursor-pointer"
                    value={mod.accent}
                    onChange={(e) => setCandidate({ ...mod, accent: e.target.value })}
                  />
                </label>
              </div>
              <Preview mod={mod} />
              <For each={mod.spec.manifest.settings}>
                {(setting) => {
                  const element = mod.spec.layout.elements.find(
                    (item) => item.id === setting.target,
                  )!;
                  const change = (value: string | boolean | number) => {
                    const elements = mod.spec.layout.elements.map((item) =>
                      item === element ? { ...item, [setting.property]: value } : item,
                    );
                    setCandidate({ ...mod, spec: { ...mod.spec, layout: { elements } } });
                  };
                  const label = setting.label;
                  const property = setting.property;
                  const text = element.type === 'text' ? element.text : '';
                  return (
                    <label
                      key={setting.target + property}
                      className="flex items-center justify-between gap-3 text-body"
                    >
                      <span className="min-w-0 break-words">{label}</span>
                      <Show when={property === 'visible'}>
                        <input
                          type="checkbox"
                          className="size-5 appearance-auto"
                          checked={element.visible}
                          onChange={(e) => change(e.target.checked)}
                        />
                      </Show>
                      <Show when={property === 'opacity'}>
                        <input
                          type="range"
                          className="max-w-1/2 appearance-auto"
                          min={0}
                          max={1}
                          step={0.01}
                          value={element.opacity}
                          onChange={(e) => change(e.target.valueAsNumber)}
                        />
                      </Show>
                      <Show when={property === 'color'}>
                        <input
                          type="color"
                          className="h-7 w-10"
                          value={
                            element.color === 'accent' ? mod.accent : element.color.slice(0, 7)
                          }
                          onChange={(e) => change(e.target.value)}
                        />
                      </Show>
                      <Show when={property === 'text' && !setting.choices}>
                        <input
                          type="text"
                          className="max-w-1/2 rounded bg-muted p-2"
                          required
                          maxLength={100}
                          value={text}
                          onChange={(e) => change(e.target.value)}
                        />
                      </Show>
                      <Show when={setting.choices}>
                        {(choices) => (
                          <select
                            className="max-w-1/2 rounded bg-muted p-2"
                            value={text}
                            onChange={(e) => change(e.target.value)}
                          >
                            <For each={choices}>
                              {(choice) => (
                                <option key={choice} value={choice}>
                                  {choice}
                                </option>
                              )}
                            </For>
                          </select>
                        )}
                      </Show>
                    </label>
                  );
                }}
              </For>
              <p className="text-body text-muted-foreground">{t('mod_help_backup')}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="tonal"
                  size="sm"
                  onClick={() => run(async () => download(await packMod(mod)))}
                >
                  <Download />
                  {t('mod_save')}
                </Button>
                <Button size="sm" onClick={save}>
                  {selected && imported ? t('mod_replace') : t('mod_apply')}
                </Button>
              </div>
            </>
          )}
        </Show>
        <Show when={items.length > 0}>
          <h3 className="text-subtitle text-muted-foreground">{t('mod_installed')}</h3>
          <For each={items}>
            {(item) => (
              <div key={item.id} className="flex items-center gap-2">
                <button
                  className="min-w-0 flex-1 truncate text-left text-title hover:underline"
                  onClick={() => inspect(() => readMod(item), false)}
                >
                  {item.name} · {item.version}
                </button>
                <Button
                  variant="quiet"
                  size="icon-sm"
                  aria-label={t('mod_save') + ' ' + item.name}
                  onClick={() => download(item.file)}
                >
                  <Download />
                </Button>
                <Button
                  variant="quiet"
                  size="icon-sm"
                  aria-label={t('mod_remove') + ' ' + item.name}
                  onClick={() => remove(item)}
                >
                  <Trash2 />
                </Button>
              </div>
            )}
          </For>
        </Show>
      </fieldset>
    </>
  );
};
export const ModManager = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="tonal" size="sm" onClick={() => setOpen(true)}>
        <Blocks />
        {t('mod_title')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          closeLabel={t('btn_close')}
          className="max-w-2xl"
          autoHeight={false}
          bodyClassName="gap-4 p-4 sm:p-6"
        >
          <ManagerBody close={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
};
