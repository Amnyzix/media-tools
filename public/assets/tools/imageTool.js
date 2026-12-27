import { el, formatBytes, icon } from '../dom.js';
import { computeCenteredRect, createCropEditor, resolveRatioValue } from './cropEditor.js';

const FORMATS = [
  { value: 'jpg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
  { value: 'heic', label: 'HEIC' },
];

const QUALITY_PRESETS = [
  { value: 55, label: 'Low', hint: 'Smaller file' },
  { value: 80, label: 'Medium', hint: 'Balanced' },
  { value: 95, label: 'High', hint: 'Best detail' },
];

const CROP_RATIOS = [
  { value: 'free', label: 'Free' },
  { value: 'original', label: 'Original' },
  { value: '1:1', label: '1:1' },
  { value: '16:9', label: '16:9' },
  { value: '4:3', label: '4:3' },
  { value: '3:2', label: '3:2' },
  { value: '9:16', label: '9:16' },
];

const RESIZE_PX_PRESETS = [
  { value: '512', label: '512 px' },
  { value: '1080', label: '1080 px' },
  { value: '1280', label: '1280 (HD)' },
  { value: '1920', label: '1920 (Full HD)' },
];

function computeResizeTarget(options, naturalSize) {
  if (!naturalSize || !naturalSize.width || !naturalSize.height) return null;
  const natW = naturalSize.width;
  const natH = naturalSize.height;
  const unit = options.unit === 'percent' ? 'percent' : 'px';
  const keepAspect = options.keepAspectRatio !== false;
  const noUpscale = options.withoutEnlargement !== false;

  let outW = natW;
  let outH = natH;
  let hasTarget = false;

  if (unit === 'px') {
    const reqW = Number.parseInt(options.width, 10);
    const reqH = Number.parseInt(options.height, 10);
    const hasW = Number.isFinite(reqW) && reqW > 0;
    const hasH = Number.isFinite(reqH) && reqH > 0;
    if (hasW || hasH) {
      hasTarget = true;
      if (keepAspect) {
        let scale = 1;
        if (hasW && hasH) {
          scale = Math.min(reqW / natW, reqH / natH);
        } else if (hasW) {
          scale = reqW / natW;
        } else {
          scale = reqH / natH;
        }
        if (noUpscale && scale > 1) scale = 1;
        outW = Math.max(1, Math.round(natW * scale));
        outH = Math.max(1, Math.round(natH * scale));
      } else {
        outW = hasW ? (noUpscale ? Math.min(natW, reqW) : reqW) : natW;
        outH = hasH ? (noUpscale ? Math.min(natH, reqH) : reqH) : natH;
      }
    }
  } else if (keepAspect) {
    const pct = Number.parseFloat(options.percent);
    if (Number.isFinite(pct) && pct > 0) {
      hasTarget = true;
      outW = Math.max(1, Math.round((natW * pct) / 100));
      outH = Math.max(1, Math.round((natH * pct) / 100));
    }
  } else {
    const wPct = Number.parseFloat(options.widthPercent);
    const hPct = Number.parseFloat(options.heightPercent);
    const hasWPct = Number.isFinite(wPct) && wPct > 0;
    const hasHPct = Number.isFinite(hPct) && hPct > 0;
    if (hasWPct || hasHPct) {
      hasTarget = true;
      const effW = hasWPct ? wPct : 100;
      const effH = hasHPct ? hPct : 100;
      outW = Math.max(1, Math.round((natW * effW) / 100));
      outH = Math.max(1, Math.round((natH * effH) / 100));
    }
  }

  const natRatio = natW / natH;
  const outRatio = outW / outH;
  const isStretched =
    !keepAspect && Math.abs(outRatio - natRatio) / natRatio > 0.02;
  const isUpscaled = outW > natW || outH > natH;

  return {
    natW,
    natH,
    outW,
    outH,
    hasTarget,
    scaleX: outW / natW,
    scaleY: outH / natH,
    isStretched,
    isUpscaled,
  };
}

function fitIntoBox(w, h, maxW, maxH) {
  if (w <= 0 || h <= 0 || maxW <= 0 || maxH <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(maxW / w, maxH / h);
  return {
    width: w * scale,
    height: h * scale,
  };
}

function createResizePreview({ src, alt, options, onNaturalSize, onReset }) {
  let natSize = null;
  let currentOptions = options;

  const stage = el('div', {
    className:
      'relative flex h-[300px] w-full items-center justify-center overflow-hidden rounded-lg sm:h-[380px]',
  });

  const ghostBox = el('div', {
    className:
      'pointer-events-none absolute rounded border border-dashed border-neutral-400 transition-all duration-150 dark:border-neutral-600/80',
    style: { display: 'none' },
  });

  const img = el('img', {
    src,
    alt,
    draggable: 'false',
    className: 'relative block select-none rounded object-fill transition-all duration-150',
    style: { display: 'none' },
  });

  stage.append(ghostBox, img);

  const readoutText = el(
    'span',
    { className: 'font-mono text-[11px] font-medium text-neutral-700 dark:text-neutral-300' },
    'Loading image preview...'
  );

  const stretchedBadge = el(
    'span',
    {
      className:
        'hidden rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
    },
    'Stretched'
  );

  const upscaledBadge = el(
    'span',
    {
      className:
        'hidden rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
    },
    'Upscaled'
  );

  const originalText = el(
    'span',
    { className: 'font-mono text-[11px] text-neutral-500 dark:text-neutral-400' },
    ''
  );

  const resetBtn = el(
    'button',
    {
      type: 'button',
      className:
        'rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-200/70 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:border-neutral-500 dark:hover:bg-neutral-700',
      onClick: () => {
        if (typeof onReset === 'function') onReset();
      },
    },
    'Reset'
  );

  const container = el(
    'div',
    {
      className:
        'flex w-full select-none flex-col items-center gap-3 rounded-xl border border-neutral-200 bg-neutral-100 p-3 sm:p-4 dark:border-carbon-700 dark:bg-carbon-950',
    },
    stage,
    el(
      'div',
      { className: 'flex w-full flex-wrap items-center justify-between gap-2 px-1' },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        readoutText,
        stretchedBadge,
        upscaledBadge
      ),
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-3' },
        originalText,
        resetBtn
      )
    )
  );

  function render() {
    if (!natSize || !natSize.width || !natSize.height) return;
    const target = computeResizeTarget(currentOptions, natSize);
    if (!target) return;

    const stageW = stage.clientWidth || 560;
    const stageH = stage.clientHeight || 300;
    const maxW = Math.max(80, stageW - 16);
    const maxH = Math.max(80, stageH - 16);

    let imgW;
    let imgH;
    let ghostW;
    let ghostH;

    if (target.isUpscaled) {
      const fittedOut = fitIntoBox(target.outW, target.outH, maxW, maxH);
      imgW = Math.max(24, fittedOut.width);
      imgH = Math.max(24, fittedOut.height);
      const scaleRatio = Math.min(fittedOut.width / target.outW, fittedOut.height / target.outH);
      ghostW = Math.max(12, target.natW * scaleRatio);
      ghostH = Math.max(12, target.natH * scaleRatio);
    } else {
      const fittedNat = fitIntoBox(target.natW, target.natH, maxW, maxH);
      ghostW = fittedNat.width;
      ghostH = fittedNat.height;
      imgW = Math.max(24, fittedNat.width * target.scaleX);
      imgH = Math.max(24, fittedNat.height * target.scaleY);
    }

    ghostBox.style.display = 'block';
    ghostBox.style.width = `${Math.round(ghostW)}px`;
    ghostBox.style.height = `${Math.round(ghostH)}px`;

    img.style.display = 'block';
    img.style.width = `${Math.round(imgW)}px`;
    img.style.height = `${Math.round(imgH)}px`;

    readoutText.textContent = target.hasTarget
      ? `Output: ${target.outW} x ${target.outH} px`
      : `Output: ${target.natW} x ${target.natH} px`;
    originalText.textContent = `Original: ${target.natW} x ${target.natH} px`;

    stretchedBadge.classList.toggle('hidden', !target.isStretched);
    upscaledBadge.classList.toggle('hidden', !target.isUpscaled);
  }

  function handleLoad() {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      natSize = { width: img.naturalWidth, height: img.naturalHeight };
      if (typeof onNaturalSize === 'function') onNaturalSize(natSize);
      requestAnimationFrame(render);
    }
  }

  img.addEventListener('load', handleLoad);
  img.addEventListener('error', () => {
    readoutText.textContent = 'Preview unavailable for this image format';
    originalText.textContent = '';
    ghostBox.style.display = 'none';
    img.style.display = 'none';
  });

  if (img.complete && img.naturalWidth > 0) {
    handleLoad();
  }

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (natSize) render();
    });
    ro.observe(stage);
  }

  return {
    element: container,
    update(nextOptions) {
      currentOptions = nextOptions;
      render();
    },
  };
}

function getSinglePreviewSource(state) {
  if (state.chainedSource?.jobId && state.chainedSource.kind === 'image') {
    return {
      src: `/api/jobs/${encodeURIComponent(state.chainedSource.jobId)}/preview`,
      alt: state.chainedSource.filename || 'Image preview',
    };
  }
  if (state.files?.length === 1 && state.filePreviews?.[0]) {
    return {
      src: state.filePreviews[0],
      alt: state.files[0].name || 'Image preview',
    };
  }
  return null;
}

function renderMetadataInspector(theme, report) {
  if (!report || report.loading) {
    return el(
      'div',
      { className: `flex items-center gap-2.5 rounded-xl border p-4 text-sm ${theme.softBannerClass}` },
      icon('Loader2', `h-4 w-4 animate-spin ${theme.accentTextClass}`),
      el('span', { className: 'text-neutral-700 dark:text-neutral-200' }, 'Inspecting embedded metadata...')
    );
  }

  const items = report.items || [];
  if (items.length === 0) {
    return el(
      'div',
      { className: `rounded-xl border p-4 text-xs text-neutral-600 dark:text-neutral-300 ${theme.softBannerClass}` },
      'EXIF, GPS, XMP, and IPTC metadata will be removed while keeping visual orientation.'
    );
  }

  if (items.length === 1 && (report.totalFiles || 1) === 1) {
    const item = items[0];
    if (item.error) {
      return el(
        'div',
        { className: 'rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300' },
        `Could not inspect metadata preview: ${item.error}. Metadata will still be stripped on processing.`
      );
    }

    const meta = item.metadata;
    if (!meta || !meta.hasAny) {
      return el(
        'div',
        { className: 'flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200' },
        icon('CheckCircle2', 'mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400'),
        el(
          'div',
          {},
          el('div', { className: 'font-semibold' }, 'Already clean'),
          el('div', { className: 'mt-0.5 text-xs text-emerald-800/80 dark:text-emerald-300/80' }, 'No EXIF, GPS, XMP, or IPTC metadata was detected in this image.')
        )
      );
    }

    const badges = [];
    if (meta.hasExif) badges.push(`EXIF (${formatBytes(meta.exifBytes)})`);
    if (meta.hasXmp) badges.push(`XMP (${formatBytes(meta.xmpBytes)})`);
    if (meta.hasIptc) badges.push(`IPTC (${formatBytes(meta.iptcBytes)})`);

    const header = el(
      'div',
      { className: `space-y-2 rounded-xl border p-3.5 ${theme.softBannerClass}` },
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        el(
          'span',
          { className: 'text-sm font-semibold text-neutral-900 dark:text-neutral-100' },
          meta.entries.length > 0
            ? `${meta.entries.length} metadata field${meta.entries.length > 1 ? 's' : ''} to remove`
            : 'Embedded metadata block found'
        ),
        meta.hasGps
          ? el(
              'span',
              { className: 'inline-flex items-center gap-1 rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-950/70 dark:text-red-300' },
              icon('AlertTriangle', 'h-3 w-3'),
              'GPS location'
            )
          : null
      ),
      el(
        'div',
        { className: 'flex flex-wrap gap-1.5' },
        badges.map((b) =>
          el(
            'span',
            { className: 'rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-[10px] font-medium text-neutral-700 dark:border-carbon-700 dark:bg-carbon-900 dark:text-neutral-300' },
            b
          )
        )
      )
    );

    if (meta.entries.length === 0) {
      return el(
        'div',
        { className: 'space-y-3' },
        header,
        el(
          'p',
          { className: 'text-xs text-neutral-600 dark:text-neutral-400' },
          'Binary or proprietary metadata block detected. It will be completely removed while keeping visual orientation.'
        )
      );
    }

    const list = el(
      'div',
      {
        className:
          'max-h-72 divide-y divide-neutral-200 overflow-y-auto rounded-xl border border-neutral-200 bg-white dark:divide-carbon-700 dark:border-carbon-700 dark:bg-carbon-900',
      },
      meta.entries.map((entry) =>
        el(
          'div',
          { className: 'flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs' },
          el(
            'div',
            { className: 'flex min-w-0 flex-wrap items-center gap-1.5' },
            el('span', { className: 'font-medium text-neutral-500 dark:text-neutral-400' }, entry.label),
            entry.sensitive
              ? el(
                  'span',
                  { className: 'rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300' },
                  'Private'
                )
              : null
          ),
          el('span', { className: 'max-w-[58%] break-words text-right font-mono text-neutral-900 dark:text-neutral-100' }, entry.value)
        )
      )
    );

    return el('div', { className: 'space-y-3' }, header, list);
  }

  // Batch inspection summary.
  const withMeta = items.filter((it) => it.metadata?.hasAny).length;
  const withGps = items.filter((it) => it.metadata?.hasGps).length;
  const extraCount = Math.max(0, (report.totalFiles || items.length) - items.length);

  return el(
    'div',
    { className: 'space-y-3' },
    el(
      'div',
      { className: `space-y-1 rounded-xl border p-3.5 ${theme.softBannerClass}` },
      el(
        'div',
        { className: 'text-sm font-semibold text-neutral-900 dark:text-neutral-100' },
        `${withMeta} of ${items.length} scanned image${items.length > 1 ? 's' : ''} contain metadata`
      ),
      withGps > 0
        ? el(
            'div',
            { className: 'text-xs font-medium text-red-700 dark:text-red-300' },
            `${withGps} image${withGps > 1 ? 's' : ''} include GPS location coordinates.`
          )
        : null,
      extraCount > 0
        ? el(
            'div',
            { className: 'text-[11px] text-neutral-500 dark:text-neutral-400' },
            `Showing preview for first ${items.length} images. All ${report.totalFiles} will be cleaned and zipped.`
          )
        : null
    ),
    el(
      'div',
      { className: 'max-h-64 divide-y divide-neutral-200 overflow-y-auto rounded-xl border border-neutral-200 bg-white dark:divide-carbon-700 dark:border-carbon-700 dark:bg-carbon-900' },
      items.map((it) => {
        const meta = it.metadata;
        const fieldCount = meta?.entries?.length || 0;
        const summary = it.error
          ? 'Unreadable preview'
          : !meta?.hasAny
            ? 'Clean'
            : fieldCount > 0
              ? `${fieldCount} field${fieldCount > 1 ? 's' : ''}`
              : 'Metadata block';

        return el(
          'div',
          { className: 'flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs' },
          el('span', { className: 'min-w-0 truncate font-medium text-neutral-800 dark:text-neutral-200' }, it.filename),
          el(
            'div',
            { className: 'flex shrink-0 items-center gap-1.5' },
            meta?.hasGps
              ? el(
                  'span',
                  { className: 'rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300' },
                  'GPS'
                )
              : null,
            el(
              'span',
              {
                className: `rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                  meta?.hasAny
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                }`,
              },
              summary
            )
          )
        );
      })
    )
  );
}

export function createImageControls(tool, state) {
  const theme = tool.theme;

  if (tool.action === 'convert') {
    const format = state.options.format || 'webp';
    const quality = Number(state.options.quality ?? 80);
    state.options.format = format;
    state.options.quality = quality;

    const qualityButtons = QUALITY_PRESETS.map((preset) => {
      const active = quality === preset.value;
      return el(
        'button',
        {
          type: 'button',
          className: `flex flex-col items-center justify-center rounded-xl border px-3 py-2.5 text-center transition-colors ${
            active
              ? theme.chipActiveClass
              : `border-neutral-200 bg-neutral-50 text-neutral-800 dark:border-carbon-700 dark:bg-carbon-850 dark:text-neutral-200 ${theme.chipHoverClass}`
          }`,
          'aria-pressed': active ? 'true' : 'false',
          onClick: () => {
            state.options.quality = preset.value;
            state.rerenderControls();
          },
        },
        el('span', { className: 'text-sm font-semibold' }, preset.label),
        el(
          'span',
          {
            className: `mt-0.5 text-[11px] ${
              active ? theme.chipHintActiveClass : 'text-neutral-500 dark:text-neutral-400'
            }`,
          },
          preset.hint
        )
      );
    });

    const chips = FORMATS.map((fmt) => {
      const active = format === fmt.value;
      return el(
        'button',
        {
          type: 'button',
          className: `mls-chip ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
          onClick: () => {
            state.options.format = fmt.value;
            state.rerenderControls();
          },
        },
        fmt.label
      );
    });

    return el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        {},
        el('span', { className: 'mls-label' }, 'Target format'),
        el('div', { className: 'grid grid-cols-3 gap-2 sm:grid-cols-5' }, chips)
      ),
      el(
        'div',
        {},
        el('span', { className: 'mls-label' }, 'Quality'),
        el('div', { className: 'grid grid-cols-3 gap-2' }, qualityButtons)
      )
    );
  }

  if (tool.action === 'resize' || tool.action === 'crop') {
    const isCrop = tool.action === 'crop';
    const operation = isCrop ? 'crop' : 'resize';
    state.options.operation = operation;

    if (state.options.unit === undefined) state.options.unit = 'px';
    if (state.options.keepAspectRatio === undefined) state.options.keepAspectRatio = true;
    if (state.options.withoutEnlargement === undefined) state.options.withoutEnlargement = true;
    if (isCrop && state.options.aspectRatio === undefined) state.options.aspectRatio = 'free';

    const unit = state.options.unit === 'percent' ? 'percent' : 'px';
    const keepAspectRatio = state.options.keepAspectRatio !== false;
    const singlePreview = getSinglePreviewSource(state);
    const isBatch = (state.files?.length || 0) > 1;
    const useInteractiveCrop = isCrop && Boolean(singlePreview) && !isBatch;

    if (unit === 'percent' && state.options.percent === undefined) {
      state.options.percent = isCrop ? '80' : '50';
    }

    const sections = [];

    let cropEditor = null;
    let resizePreview = null;
    let widthInputEl = null;
    let heightInputEl = null;
    let pctInputEl = null;
    let wPctInputEl = null;
    let hPctInputEl = null;

    const updateResizeReadout = () => {
      if (resizePreview) {
        resizePreview.update(state.options);
      }
    };

    const syncInputsFromRect = (rect) => {
      const nat = state.options.naturalSize;
      state.options.cropRect = { ...rect };
      state.options.width = String(rect.width);
      state.options.height = String(rect.height);
      if (widthInputEl) widthInputEl.value = String(rect.width);
      if (heightInputEl) heightInputEl.value = String(rect.height);
      if (nat && nat.width > 0 && nat.height > 0) {
        const wPct = Math.max(1, Math.min(100, Math.round((rect.width / nat.width) * 100)));
        const hPct = Math.max(1, Math.min(100, Math.round((rect.height / nat.height) * 100)));
        state.options.widthPercent = String(wPct);
        state.options.heightPercent = String(hPct);
        state.options.percent = String(Math.round((wPct + hPct) / 2));
        if (pctInputEl) pctInputEl.value = String(wPct);
        if (wPctInputEl) wPctInputEl.value = String(wPct);
        if (hPctInputEl) hPctInputEl.value = String(hPct);
      }
    };

    const applyPxInputsToCropBox = (changedField) => {
      const nat = state.options.naturalSize;
      if (!cropEditor || !nat || !nat.width || !nat.height) return;
      const cur = state.options.cropRect || { x: 0, y: 0, width: nat.width, height: nat.height };
      const ratioVal =
        resolveRatioValue(state.options.aspectRatio, nat) ||
        (keepAspectRatio && cur.height > 0 ? cur.width / cur.height : null);

      let nextW = Number.parseInt(state.options.width, 10);
      let nextH = Number.parseInt(state.options.height, 10);

      if (changedField === 'width' && Number.isFinite(nextW) && nextW > 0) {
        nextW = Math.min(nat.width, Math.max(24, nextW));
        nextH = ratioVal ? Math.round(nextW / ratioVal) : cur.height;
      } else if (changedField === 'height' && Number.isFinite(nextH) && nextH > 0) {
        nextH = Math.min(nat.height, Math.max(24, nextH));
        nextW = ratioVal ? Math.round(nextH * ratioVal) : cur.width;
      } else {
        return;
      }

      if (nextW > nat.width) {
        nextW = nat.width;
        if (ratioVal) nextH = Math.round(nextW / ratioVal);
      }
      if (nextH > nat.height) {
        nextH = nat.height;
        if (ratioVal) nextW = Math.round(nextH * ratioVal);
      }

      const cx = cur.x + cur.width / 2;
      const cy = cur.y + cur.height / 2;
      const nextRect = {
        x: Math.max(0, Math.min(nat.width - nextW, Math.round(cx - nextW / 2))),
        y: Math.max(0, Math.min(nat.height - nextH, Math.round(cy - nextH / 2))),
        width: nextW,
        height: nextH,
      };
      state.options.cropRect = nextRect;
      cropEditor.setRect(nextRect);
      if (changedField === 'width' && heightInputEl && ratioVal) {
        state.options.height = String(nextH);
        heightInputEl.value = String(nextH);
      } else if (changedField === 'height' && widthInputEl && ratioVal) {
        state.options.width = String(nextW);
        widthInputEl.value = String(nextW);
      }
    };

    const applyPercentInputsToCropBox = () => {
      const nat = state.options.naturalSize;
      if (!cropEditor || !nat || !nat.width || !nat.height) return;
      let wPct;
      let hPct;
      if (keepAspectRatio) {
        const p = Number.parseFloat(state.options.percent);
        if (!Number.isFinite(p) || p < 1) return;
        wPct = Math.min(100, p);
        hPct = Math.min(100, p);
      } else {
        wPct = Number.parseFloat(state.options.widthPercent);
        hPct = Number.parseFloat(state.options.heightPercent);
        wPct = Number.isFinite(wPct) && wPct >= 1 ? Math.min(100, wPct) : 100;
        hPct = Number.isFinite(hPct) && hPct >= 1 ? Math.min(100, hPct) : 100;
      }
      const nextW = Math.max(1, Math.round((nat.width * wPct) / 100));
      const nextH = Math.max(1, Math.round((nat.height * hPct) / 100));
      const cur = state.options.cropRect || { x: 0, y: 0, width: nat.width, height: nat.height };
      const cx = cur.x + cur.width / 2;
      const cy = cur.y + cur.height / 2;
      const nextRect = {
        x: Math.max(0, Math.min(nat.width - nextW, Math.round(cx - nextW / 2))),
        y: Math.max(0, Math.min(nat.height - nextH, Math.round(cy - nextH / 2))),
        width: nextW,
        height: nextH,
      };
      state.options.cropRect = nextRect;
      cropEditor.setRect(nextRect);
    };

    if (isCrop) {
      if (isBatch) {
        sections.push(
          el(
            'div',
            { className: `rounded-xl border px-4 py-3 text-xs text-neutral-600 dark:text-neutral-300 ${theme.softBannerClass}` },
            `Batch crop applies a centered crop to all ${state.files.length} images using the dimensions or aspect ratio below.`
          )
        );
      }

      const ratioChoices = useInteractiveCrop
        ? CROP_RATIOS
        : CROP_RATIOS.filter((r) => r.value !== 'original');

      const activeRatio = state.options.aspectRatio || 'free';
      sections.push(
        el(
          'div',
          {},
          el('span', { className: 'mls-label' }, 'Aspect ratio'),
          el(
            'div',
            { className: 'flex flex-wrap gap-2' },
            ratioChoices.map((r) => {
              const active = activeRatio === r.value;
              return el(
                'button',
                {
                  type: 'button',
                  className: `mls-chip text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
                  onClick: () => {
                    state.options.aspectRatio = r.value;
                    if (r.value !== 'free' && !useInteractiveCrop) {
                      state.options.width = '';
                      state.options.height = '';
                    }
                    if (cropEditor) {
                      const next = cropEditor.applyAspectRatio(r.value);
                      if (next) syncInputsFromRect(next);
                    } else if (useInteractiveCrop && state.options.naturalSize) {
                      const ratioVal = resolveRatioValue(r.value, state.options.naturalSize);
                      state.options.cropRect = computeCenteredRect(
                        state.options.naturalSize.width,
                        state.options.naturalSize.height,
                        ratioVal
                      );
                    }
                    state.rerenderControls();
                  },
                },
                r.label
              );
            })
          )
        )
      );

      if (useInteractiveCrop) {
        cropEditor = createCropEditor({
          src: singlePreview.src,
          alt: singlePreview.alt,
          aspectRatio: activeRatio,
          keepAspectRatio,
          rect: state.options.cropRect || null,
          onNaturalSize: (size) => {
            state.options.naturalSize = size;
          },
          onRectChange: (nextRect) => {
            syncInputsFromRect(nextRect);
          },
        });
        if (state.previewSlot) {
          state.previewSlot.appendChild(cropEditor.element);
        } else {
          sections.push(cropEditor.element);
        }
      }
    } else if (singlePreview && !isBatch) {
      resizePreview = createResizePreview({
        src: singlePreview.src,
        alt: singlePreview.alt,
        options: state.options,
        onNaturalSize: (size) => {
          state.options.naturalSize = size;
        },
        onReset: () => {
          state.options.width = '';
          state.options.height = '';
          state.options.percent = '';
          state.options.widthPercent = '';
          state.options.heightPercent = '';
          state.rerenderControls();
        },
      });
      if (state.previewSlot) {
        state.previewSlot.appendChild(resizePreview.element);
      } else {
        sections.push(resizePreview.element);
      }
    }

    const unitToggle = el(
      'div',
      { className: 'grid grid-cols-2 gap-2' },
      [
        { value: 'px', label: 'Width x Height (px)' },
        { value: 'percent', label: 'Percentage (%)' },
      ].map((opt) => {
        const active = unit === opt.value;
        return el(
          'button',
          {
            type: 'button',
            className: `mls-chip ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
            'aria-pressed': active ? 'true' : 'false',
            onClick: () => {
              state.options.unit = opt.value;
              if (opt.value === 'percent' && state.options.percent === undefined) {
                state.options.percent = isCrop ? '80' : '50';
              }
              state.rerenderControls();
            },
          },
          opt.label
        );
      })
    );

    sections.push(el('div', {}, el('span', { className: 'mls-label' }, 'Dimensions unit'), unitToggle));

    if (unit === 'px') {
      if (!isCrop) {
        sections.push(
          el(
            'div',
            {},
            el('span', { className: 'mls-label' }, 'Quick presets'),
            el(
              'div',
              { className: 'grid grid-cols-2 gap-2 sm:grid-cols-4' },
              RESIZE_PX_PRESETS.map((preset) => {
                const active = String(state.options.width || '') === preset.value && !state.options.height;
                return el(
                  'button',
                  {
                    type: 'button',
                    className: `mls-chip font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
                    onClick: () => {
                      state.options.width = preset.value;
                      if (keepAspectRatio) {
                        state.options.height = '';
                      }
                      state.rerenderControls();
                    },
                  },
                  preset.label
                );
              })
            )
          )
        );
      }

      widthInputEl = el('input', {
        type: 'number',
        min: '1',
        max: '16384',
        placeholder: isCrop && state.options.aspectRatio && state.options.aspectRatio !== 'free' ? 'Auto (ratio)' : 'Auto',
        value: state.options.width || '',
        className: `mls-input ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.width = e.target.value.trim();
          if (isCrop && !useInteractiveCrop && state.options.width) {
            state.options.aspectRatio = 'free';
          }
          if (useInteractiveCrop) applyPxInputsToCropBox('width');
          updateResizeReadout();
        },
      });

      heightInputEl = el('input', {
        type: 'number',
        min: '1',
        max: '16384',
        placeholder: isCrop && state.options.aspectRatio && state.options.aspectRatio !== 'free' ? 'Auto (ratio)' : 'Auto',
        value: state.options.height || '',
        className: `mls-input ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.height = e.target.value.trim();
          if (isCrop && !useInteractiveCrop && state.options.height) {
            state.options.aspectRatio = 'free';
          }
          if (useInteractiveCrop) applyPxInputsToCropBox('height');
          updateResizeReadout();
        },
      });

      sections.push(
        el(
          'div',
          { className: 'grid grid-cols-[1fr_auto_1fr] items-end gap-2' },
          el('label', { className: 'block' }, el('span', { className: 'mls-label' }, 'Width (px)'), widthInputEl),
          el('span', { className: 'pb-2.5 text-sm font-medium text-neutral-400 dark:text-neutral-500' }, 'x'),
          el('label', { className: 'block' }, el('span', { className: 'mls-label' }, 'Height (px)'), heightInputEl)
        )
      );
    } else if (keepAspectRatio) {
      const maxPct = isCrop ? 100 : 400;
      const presets = isCrop ? ['50', '75', '80', '90'] : ['25', '50', '75', '150'];
      pctInputEl = el('input', {
        type: 'number',
        min: '1',
        max: String(maxPct),
        step: '1',
        value: state.options.percent || '',
        placeholder: isCrop ? '80' : '50',
        className: `mls-input font-mono ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.percent = e.target.value.trim();
          if (useInteractiveCrop) applyPercentInputsToCropBox();
          updateResizeReadout();
        },
      });

      sections.push(
        el(
          'div',
          { className: 'space-y-3' },
          el(
            'div',
            {},
            el('span', { className: 'mls-label' }, `Scale percentage (1-${maxPct}%)`),
            pctInputEl
          ),
          el(
            'div',
            { className: 'grid grid-cols-4 gap-2' },
            presets.map((p) => {
              const active = String(state.options.percent) === p;
              return el(
                'button',
                {
                  type: 'button',
                  className: `mls-chip font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
                  onClick: () => {
                    state.options.percent = p;
                    if (useInteractiveCrop) applyPercentInputsToCropBox();
                    state.rerenderControls();
                  },
                },
                `${p}%`
              );
            })
          )
        )
      );
    } else {
      const maxPct = isCrop ? 100 : 400;
      wPctInputEl = el('input', {
        type: 'number',
        min: '1',
        max: String(maxPct),
        step: '1',
        placeholder: '100',
        value: state.options.widthPercent || '',
        className: `mls-input font-mono ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.widthPercent = e.target.value.trim();
          if (useInteractiveCrop) applyPercentInputsToCropBox();
          updateResizeReadout();
        },
      });
      hPctInputEl = el('input', {
        type: 'number',
        min: '1',
        max: String(maxPct),
        step: '1',
        placeholder: '100',
        value: state.options.heightPercent || '',
        className: `mls-input font-mono ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.heightPercent = e.target.value.trim();
          if (useInteractiveCrop) applyPercentInputsToCropBox();
          updateResizeReadout();
        },
      });

      sections.push(
        el(
          'div',
          { className: 'grid grid-cols-[1fr_auto_1fr] items-end gap-2' },
          el('label', { className: 'block' }, el('span', { className: 'mls-label' }, 'Width (%)'), wPctInputEl),
          el('span', { className: 'pb-2.5 text-sm font-medium text-neutral-400 dark:text-neutral-500' }, 'x'),
          el('label', { className: 'block' }, el('span', { className: 'mls-label' }, 'Height (%)'), hPctInputEl)
        )
      );
    }

    const keepToggle = el('input', {
      type: 'checkbox',
      className: `h-4 w-4 rounded border-neutral-300 dark:border-carbon-600 ${theme.checkboxAccentClass}`,
      checked: keepAspectRatio,
      onChange: (e) => {
        state.options.keepAspectRatio = e.target.checked;
        if (cropEditor) cropEditor.setKeepAspectRatio(e.target.checked);
        if (unit === 'percent') {
          if (!e.target.checked) {
            const fallback = state.options.percent || (isCrop ? '80' : '50');
            if (!state.options.widthPercent) state.options.widthPercent = fallback;
            if (!state.options.heightPercent) state.options.heightPercent = fallback;
          }
          state.rerenderControls();
        } else {
          updateResizeReadout();
        }
      },
    });

    const noUpscaleToggle = el('input', {
      type: 'checkbox',
      className: `h-4 w-4 rounded border-neutral-300 dark:border-carbon-600 ${theme.checkboxAccentClass}`,
      checked: state.options.withoutEnlargement !== false,
      onChange: (e) => {
        state.options.withoutEnlargement = e.target.checked;
        updateResizeReadout();
      },
    });

    sections.push(
      el(
        'div',
        { className: 'flex flex-col gap-2.5 sm:flex-row sm:gap-6' },
        el(
          'label',
          { className: 'flex cursor-pointer items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300' },
          keepToggle,
          'Keep aspect ratio'
        ),
        !isCrop && unit === 'px'
          ? el(
              'label',
              { className: 'flex cursor-pointer items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300' },
              noUpscaleToggle,
              'Do not upscale smaller images'
            )
          : null
      )
    );

    return el('div', { className: 'space-y-4' }, sections);
  }

  return renderMetadataInspector(theme, state.exifReport);
}

export function appendImageOptions(formDataOrPayload, tool, options) {
  const assign = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    if (formDataOrPayload instanceof FormData) {
      formDataOrPayload.append(k, String(v));
    } else {
      formDataOrPayload[k] = v;
    }
  };

  if (tool.action === 'convert') {
    assign('format', options.format || 'webp');
    assign('quality', options.quality ?? 80);
  } else if (tool.action === 'resize' || tool.action === 'crop') {
    const operation = tool.action === 'crop' ? 'crop' : 'resize';
    const unit = options.unit === 'percent' ? 'percent' : 'px';
    const keepAspectRatio = options.keepAspectRatio !== false;

    assign('operation', operation);
    assign('unit', unit);
    assign('keepAspectRatio', keepAspectRatio);

    if (operation === 'resize') {
      if (unit === 'px') {
        if (!options.width && !options.height) {
          throw new Error('Enter a width, a height, or both before resizing.');
        }
        assign('width', options.width);
        assign('height', options.height);
        assign('withoutEnlargement', options.withoutEnlargement !== false);
      } else if (keepAspectRatio) {
        const pct = Number(options.percent);
        if (!Number.isFinite(pct) || pct < 1 || pct > 400) {
          throw new Error('Enter a percentage between 1 and 400.');
        }
        assign('percent', pct);
      } else {
        if (!options.widthPercent && !options.heightPercent) {
          throw new Error('Enter a width or height percentage.');
        }
        assign('widthPercent', options.widthPercent);
        assign('heightPercent', options.heightPercent);
      }
    } else if (options.cropRect && options.cropRect.width > 0 && options.cropRect.height > 0) {
      assign('cropX', Math.max(0, Math.round(options.cropRect.x || 0)));
      assign('cropY', Math.max(0, Math.round(options.cropRect.y || 0)));
      assign('cropWidth', Math.max(1, Math.round(options.cropRect.width)));
      assign('cropHeight', Math.max(1, Math.round(options.cropRect.height)));
    } else {
      const ratio = options.aspectRatio && options.aspectRatio !== 'free' && options.aspectRatio !== 'original'
        ? options.aspectRatio
        : '';
      if (unit === 'px') {
        if (!options.width && !options.height && !ratio) {
          throw new Error('Enter crop width/height or choose an aspect ratio preset.');
        }
        assign('width', options.width);
        assign('height', options.height);
        assign('aspectRatio', ratio);
      } else if (keepAspectRatio) {
        const pct = Number(options.percent);
        if (!Number.isFinite(pct) || pct < 1 || pct > 100) {
          throw new Error('Enter a crop percentage between 1 and 100.');
        }
        assign('percent', pct);
      } else {
        if (!options.widthPercent && !options.heightPercent) {
          throw new Error('Enter a crop width or height percentage.');
        }
        assign('widthPercent', options.widthPercent);
        assign('heightPercent', options.heightPercent);
      }
    }
  }
}
