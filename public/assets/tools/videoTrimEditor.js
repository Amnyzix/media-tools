import { clear, el, formatDuration, icon } from '../dom.js';
import { parseTimecodeClient } from './audioTrimEditor.js';

export { parseTimecodeClient };

const ACCENT_STYLES = {
  violet: {
    handle: 'bg-violet-600 hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400',
    band: 'border-y-2 border-violet-500 bg-violet-500/10 dark:border-violet-400 dark:bg-violet-500/15',
    label: 'text-violet-600 dark:text-violet-300',
  },
  cyan: {
    handle: 'bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:hover:bg-cyan-400',
    band: 'border-y-2 border-cyan-500 bg-cyan-500/10 dark:border-cyan-400 dark:bg-cyan-500/15',
    label: 'text-cyan-600 dark:text-cyan-300',
  },
  fuchsia: {
    handle: 'bg-fuchsia-600 hover:bg-fuchsia-500 dark:bg-fuchsia-500 dark:hover:bg-fuchsia-400',
    band: 'border-y-2 border-fuchsia-500 bg-fuchsia-500/10 dark:border-fuchsia-400 dark:bg-fuchsia-500/15',
    label: 'text-fuchsia-600 dark:text-fuchsia-300',
  },
};

export function createVideoTrimEditor({
  src,
  filename = 'Video',
  theme,
  accentKey = 'violet',
  startSec = null,
  endSec = null,
  onRangeChange,
  onMetadataReady,
}) {
  const accent = ACCENT_STYLES[accentKey] || ACCENT_STYLES.violet;

  let duration = 0;
  let start = 0;
  let end = 0;
  let isPlayingSelection = false;
  let loopEnabled = false;
  let rafId = null;
  let dragState = null;
  let destroyed = false;

  const videoEl = el('video', {
    src,
    controls: true,
    preload: 'metadata',
    className: 'block max-h-[340px] w-full rounded-lg bg-black',
    'aria-label': filename,
  });

  const canvas = el('canvas', {
    className: 'block h-full w-full',
  });

  const leftMask = el('div', {
    className: 'pointer-events-none absolute bottom-0 left-0 top-0 bg-neutral-900/15 dark:bg-black/55',
    style: { width: '0%' },
  });

  const rightMask = el('div', {
    className: 'pointer-events-none absolute bottom-0 right-0 top-0 bg-neutral-900/15 dark:bg-black/55',
    style: { width: '0%' },
  });

  const playheadEl = el('div', {
    className: 'pointer-events-none absolute bottom-0 top-0 w-0.5 bg-neutral-900 shadow dark:bg-white',
    style: { left: '0%', display: 'none' },
  });

  const startHandle = el(
    'div',
    {
      dataset: { handle: 'start' },
      className: `absolute bottom-0 top-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-l-md shadow-lg transition-colors ${accent.handle}`,
      style: { touchAction: 'none' },
      title: 'Drag to set start time',
    },
    el('span', { className: 'h-5 w-0.5 rounded-full bg-white/90' })
  );

  const endHandle = el(
    'div',
    {
      dataset: { handle: 'end' },
      className: `absolute bottom-0 top-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-r-md shadow-lg transition-colors ${accent.handle}`,
      style: { touchAction: 'none' },
      title: 'Drag to set end time',
    },
    el('span', { className: 'h-5 w-0.5 rounded-full bg-white/90' })
  );

  const selectionBand = el('div', {
    dataset: { handle: 'move' },
    className: `absolute bottom-0 top-0 z-10 cursor-grab active:cursor-grabbing ${accent.band}`,
    style: { left: '0%', width: '100%', touchAction: 'none' },
    title: 'Drag to slide selected segment',
  });

  const trackWrap = el(
    'div',
    {
      className:
        'relative h-12 w-full cursor-pointer select-none overflow-hidden rounded-lg border border-neutral-200 bg-white dark:border-carbon-700 dark:bg-carbon-900',
      style: { touchAction: 'none' },
    },
    canvas,
    leftMask,
    rightMask,
    selectionBand,
    startHandle,
    endHandle,
    playheadEl
  );

  const startLabel = el('span', { className: `font-mono text-[11px] font-medium ${accent.label}` }, 'Start: 00:00.0');
  const selLabel = el('span', { className: 'font-mono text-[11px] font-medium text-neutral-900 dark:text-neutral-100' }, 'Selection: 00:00.0');
  const endLabel = el('span', { className: `font-mono text-[11px] font-medium ${accent.label}` }, 'End: 00:00.0');

  const playIconSlot = el('span', { className: 'flex items-center' }, icon('Play', 'h-3.5 w-3.5'));
  const playTextSlot = el('span', {}, 'Play selection');

  const playBtn = el(
    'button',
    {
      type: 'button',
      className: `${theme.btnPrimaryClass} px-3.5 py-2 text-xs font-semibold`,
      onClick: togglePlaySelection,
    },
    playIconSlot,
    playTextSlot
  );

  const loopToggle = el('input', {
    type: 'checkbox',
    className: `h-3.5 w-3.5 rounded border-neutral-300 bg-white dark:border-neutral-600 dark:bg-neutral-900 ${theme.checkboxAccentClass}`,
    onChange: (e) => {
      loopEnabled = e.target.checked;
    },
  });

  const clockEl = el(
    'span',
    { className: 'font-mono text-[11px] text-neutral-500 dark:text-neutral-400' },
    '00:00.0 / 00:00.0'
  );

  const resetBtn = el(
    'button',
    {
      type: 'button',
      className:
        'rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:border-neutral-500 dark:hover:bg-neutral-700',
      onClick: () => {
        if (duration <= 0) return;
        start = 0;
        end = duration;
        updateOverlayAndTicks();
        emitRange();
      },
    },
    'Reset'
  );

  const container = el(
    'div',
    {
      className:
        'flex w-full select-none flex-col gap-3.5 rounded-xl border border-neutral-200 bg-neutral-50 p-4 dark:border-carbon-700 dark:bg-carbon-950',
    },
    videoEl,
    el(
      'div',
      { className: 'space-y-2' },
      trackWrap,
      el(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2 px-0.5' },
        startLabel,
        selLabel,
        endLabel
      )
    ),
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3 dark:border-neutral-800' },
      el(
        'div',
        { className: 'flex flex-wrap items-center gap-3' },
        playBtn,
        el(
          'label',
          { className: 'flex cursor-pointer items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300' },
          loopToggle,
          'Loop'
        )
      ),
      el(
        'div',
        { className: 'flex items-center gap-3' },
        clockEl,
        resetBtn
      )
    )
  );

  function getMinGap() {
    if (duration <= 0) return 0;
    return Math.min(0.1, duration);
  }

  function clampRange(nextS, nextE) {
    if (duration <= 0) return { start: 0, end: 0 };
    const minGap = getMinGap();
    let s = Number.isFinite(nextS) ? nextS : 0;
    let e = Number.isFinite(nextE) ? nextE : duration;
    s = Math.max(0, Math.min(duration - minGap, s));
    e = Math.max(s + minGap, Math.min(duration, e));
    return {
      start: Number(s.toFixed(2)),
      end: Number(e.toFixed(2)),
    };
  }

  function drawTicks() {
    const rect = trackWrap.getBoundingClientRect();
    const cssW = Math.max(120, Math.floor(rect.width));
    const cssH = Math.max(36, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const isDark = document.documentElement.classList.contains('dark');
    const majorColor = isDark ? '#525252' : '#a3a3a3';
    const minorColor = isDark ? '#2e2e2e' : '#e5e5e5';

    const ticks = 40;
    for (let i = 0; i <= ticks; i += 1) {
      const x = (i / ticks) * cssW;
      const isMajor = i % 5 === 0;
      const h = isMajor ? cssH * 0.52 : cssH * 0.28;
      ctx.fillStyle = isMajor ? majorColor : minorColor;
      ctx.fillRect(Math.round(x), Math.round((cssH - h) / 2), 1, Math.round(h));
    }
  }

  function updateClockAndPlayhead() {
    if (duration <= 0) {
      clockEl.textContent = '00:00.0 / 00:00.0';
      playheadEl.style.display = 'none';
      return;
    }
    const cur = Math.max(0, Math.min(duration, Number(videoEl.currentTime) || 0));
    clockEl.textContent = `${formatDuration(cur)} / ${formatDuration(duration)}`;
    playheadEl.style.display = 'block';
    playheadEl.style.left = `${(cur / duration) * 100}%`;
  }

  function updateOverlayAndTicks() {
    const startPct = duration > 0 ? (start / duration) * 100 : 0;
    const endPct = duration > 0 ? (end / duration) * 100 : 100;
    const widthPct = Math.max(0, endPct - startPct);

    leftMask.style.width = `${startPct}%`;
    rightMask.style.width = `${Math.max(0, 100 - endPct)}%`;
    selectionBand.style.left = `${startPct}%`;
    selectionBand.style.width = `${widthPct}%`;
    startHandle.style.left = `${startPct}%`;
    endHandle.style.left = `${endPct}%`;

    startLabel.textContent = `Start: ${formatDuration(start)}`;
    selLabel.textContent = `Selection: ${formatDuration(Math.max(0, end - start))}`;
    endLabel.textContent = `End: ${formatDuration(end)}`;

    drawTicks();
    updateClockAndPlayhead();
  }

  function emitRange() {
    if (typeof onRangeChange === 'function' && duration > 0) {
      onRangeChange({ start, end, duration });
    }
  }

  function updatePlayButtonUi() {
    clear(playIconSlot);
    playIconSlot.appendChild(icon(isPlayingSelection ? 'Square' : 'Play', 'h-3.5 w-3.5'));
    playTextSlot.textContent = isPlayingSelection ? 'Stop' : 'Play selection';
  }

  function stopPlayback() {
    isPlayingSelection = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    try {
      videoEl.pause();
    } catch {
      // Ignore.
    }
    updatePlayButtonUi();
    updateClockAndPlayhead();
  }

  function tickPlayback() {
    if (destroyed || !isPlayingSelection) return;
    if (videoEl.currentTime >= end - 0.02) {
      if (loopEnabled && duration > 0) {
        videoEl.currentTime = start;
      } else {
        videoEl.currentTime = start;
        stopPlayback();
        return;
      }
    }
    updateClockAndPlayhead();
    rafId = requestAnimationFrame(tickPlayback);
  }

  function togglePlaySelection() {
    if (duration <= 0) return;
    if (isPlayingSelection) {
      stopPlayback();
      return;
    }
    isPlayingSelection = true;
    videoEl.currentTime = Math.max(0, Math.min(duration, start));
    updatePlayButtonUi();
    const p = videoEl.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => stopPlayback());
    }
    rafId = requestAnimationFrame(tickPlayback);
  }

  videoEl.addEventListener('timeupdate', () => {
    if (!isPlayingSelection) updateClockAndPlayhead();
  });

  videoEl.addEventListener('pause', () => {
    if (isPlayingSelection) {
      isPlayingSelection = false;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      updatePlayButtonUi();
    }
  });

  videoEl.addEventListener('loadedmetadata', () => {
    const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
    const width = videoEl.videoWidth || null;
    const height = videoEl.videoHeight || null;
    if (dur > 0) {
      duration = dur;
      const clamped = clampRange(
        startSec !== null ? startSec : 0,
        endSec !== null ? endSec : duration
      );
      start = clamped.start;
      end = clamped.end;
      if (typeof onMetadataReady === 'function') {
        onMetadataReady({ duration: dur, width, height });
      }
      emitRange();
      updateOverlayAndTicks();
    }
  });

  function clientXToTime(clientX) {
    const rect = trackWrap.getBoundingClientRect();
    if (rect.width <= 0 || duration <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  }

  function scrubTo(timeSec) {
    if (duration <= 0) return;
    try {
      videoEl.currentTime = Math.max(0, Math.min(duration, timeSec));
    } catch {
      // Ignore seek errors.
    }
  }

  trackWrap.addEventListener('pointerdown', (e) => {
    if (duration <= 0) return;
    e.preventDefault();
    const handle = e.target?.closest?.('[data-handle]')?.dataset?.handle || null;
    if (!handle) {
      scrubTo(clientXToTime(e.clientX));
      updateClockAndPlayhead();
      return;
    }

    dragState = {
      handle,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      initStart: start,
      initEnd: end,
      widthPx: Math.max(1, trackWrap.getBoundingClientRect().width),
    };

    try {
      trackWrap.setPointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
  });

  trackWrap.addEventListener('pointermove', (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId || duration <= 0) return;
    e.preventDefault();

    const dt = ((e.clientX - dragState.startClientX) / dragState.widthPx) * duration;
    const minGap = getMinGap();

    if (dragState.handle === 'start') {
      start = Number(Math.max(0, Math.min(dragState.initEnd - minGap, dragState.initStart + dt)).toFixed(2));
      scrubTo(start);
    } else if (dragState.handle === 'end') {
      end = Number(Math.min(duration, Math.max(dragState.initStart + minGap, dragState.initEnd + dt)).toFixed(2));
      scrubTo(end);
    } else if (dragState.handle === 'move') {
      const span = dragState.initEnd - dragState.initStart;
      const nextStart = Math.max(0, Math.min(duration - span, dragState.initStart + dt));
      start = Number(nextStart.toFixed(2));
      end = Number((nextStart + span).toFixed(2));
      scrubTo(start);
    }

    updateOverlayAndTicks();
    emitRange();
  });

  const endDrag = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    try {
      trackWrap.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
    dragState = null;
  };

  trackWrap.addEventListener('pointerup', endDrag);
  trackWrap.addEventListener('pointercancel', endDrag);

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed) drawTicks();
    });
    resizeObserver.observe(trackWrap);
  }

  let themeObserver = null;
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (!destroyed) drawTicks();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  requestAnimationFrame(drawTicks);

  return {
    element: container,
    setRange(nextStart, nextEnd) {
      if (duration <= 0) return;
      const clamped = clampRange(
        nextStart !== null && nextStart !== undefined ? nextStart : start,
        nextEnd !== null && nextEnd !== undefined ? nextEnd : end
      );
      start = clamped.start;
      end = clamped.end;
      updateOverlayAndTicks();
    },
    getVideoElement() {
      return videoEl;
    },
    destroy() {
      destroyed = true;
      stopPlayback();
      if (resizeObserver) resizeObserver.disconnect();
      if (themeObserver) themeObserver.disconnect();
    },
  };
}
