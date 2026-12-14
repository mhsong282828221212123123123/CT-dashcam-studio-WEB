import { For, Show } from '@jellybrick/react-solid-flow';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { inspectMod, inspectionSamples } from '@/core/mod/inspect';
import { retainFonts, type LoadedMod } from '@/core/mod/package';
import { DEFAULT_RENDER_OPTIONS, OverlayRenderer, type RenderOptions } from '@/core/renderer';

const Asset = ({ image }: { image: ImageBitmap }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const scale = Math.min(320 / image.width, 140 / image.height);
    const w = image.width * scale,
      h = image.height * scale;
    ctx.clearRect(0, 0, 320, 140);
    ctx.drawImage(image, (320 - w) / 2, (140 - h) / 2, w, h);
  }, [image]);
  return <canvas ref={canvas} width={320} height={140} className="w-full rounded bg-muted" />;
};

const Sample = ({
  mod,
  index,
  layout,
  full,
}: {
  mod: LoadedMod;
  index: number;
  layout: RenderOptions['layout'];
  full: boolean;
}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const data = inspectionSamples[index];
  useEffect(() => {
    if (!canvas.current) return;
    const release = retainFonts(mod);
    try {
      OverlayRenderer.render(canvas.current, {}, data, '2026-12-14 12:00:00', 0.1, 2, 20, {
        ...DEFAULT_RENDER_OPTIONS,
        layout,
        mod,
        pillar_pip: false,
      });
    } finally {
      release();
    }
  }, [data, mod, layout]);
  return (
    <figure>
      <figcaption>
        {data.speed_kmh} km/h · {data.steering_deg}° · {data.ap_mode}{' '}
        {data.left_blinker ? '←' : data.right_blinker ? '→' : ''}
      </figcaption>
      <canvas
        data-qa-speed={data.speed_kmh}
        ref={canvas}
        width={1280}
        height={720}
        className="block w-full rounded bg-black object-cover object-bottom"
        style={{ aspectRatio: full ? '16/9' : '4/1', height: 'auto' }}
      />
    </figure>
  );
};

export const ModInspection = ({
  mod,
  layout,
  full,
}: {
  mod: LoadedMod;
  layout: RenderOptions['layout'];
  full: boolean;
}) => {
  const { t } = useTranslation();
  const { hidden, limited } = inspectMod(mod.spec);
  return (
    <div data-qa-report="" className="mt-2 grid min-w-0 gap-3 break-words text-body">
      <Show when={hidden.length > 0}>
        <p className="text-destructive">
          {t('mod_qa_hidden')} · {hidden.join(', ')}
        </p>
      </Show>
      <Show when={limited.length > 0}>
        <p>
          {t('mod_qa_limit')}
          <br />
          {limited.join(' · ')}
        </p>
      </Show>
      <p>{t('mod_qa_tip')}</p>
      <For each={inspectionSamples}>
        {(sample, index) => (
          <Sample key={sample.speed_kmh} index={index} mod={mod} layout={layout} full={full} />
        )}
      </For>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <For each={Array.from(mod.images)}>
          {([id, image]) => (
            <figure key={id} className="min-w-0 break-all">
              <Asset image={image} />
              <figcaption>
                {mod.spec.manifest.assets[id]}
                <br />
                {mod.spec.layout.elements
                  .filter((e) => e.type === 'image' && e.asset === id)
                  .map((e) => e.id)
                  .join(', ') || '—'}
              </figcaption>
            </figure>
          )}
        </For>
      </div>
    </div>
  );
};
