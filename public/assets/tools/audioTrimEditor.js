import { clear, el, formatBytes, formatDuration, icon } from '../dom.js';

const MAX_DECODE_BYTES = 60 * 1024 * 1024;
const BAR_COUNT = 140;

export function parseTimecodeClient(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const str = String(raw).trim();
  if (!str) return null;

  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const val = Number(str);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = str.split(':');
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      return nums[0] * 60 + nums[1];
    }
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  return null;
}

function buildFallbackPeaks(seedText, count = BAR_COUNT) {
  let seed = 2166136261;
  const text = String(seedText || 'audio-wave');
  for (let i = 0; i < text.length; i += 1) {
    seed ^= text.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const peaks = new Array(count);
  for (let i = 0; i < count; i += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const rand = (seed >>> 0) / 4294967295;
    const env = 0.35 + 0.55 * Math.sin((i / count) * Math.PI);
    peaks[i] = Math.max(0.1, Math.min(0.95, env * (0.45 + rand * 0.55)));
  }
  return peaks;
}

async function decodePeaksFromArrayBuffer(arrayBuffer, count = BAR_COUNT) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API unavailable');
  }
  const ctx = new AudioCtx();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const channelData = audioBuffer.getChannelData(0);
    const totalSamples = channelData.length;
    if (!totalSamples) {
      throw new Error('Empty audio buffer');
    }
    const blockSize = Math.max(1, Math.floor(totalSamples / count));
    const peaks = new Array(count).fill(0);
    let maxPeak = 0;

    for (let i = 0; i < count; i += 1) {
      const start = i * blockSize;
      const end = Math.min(totalSamples, start + blockSize);
      let sumSq = 0;
      let localMax = 0;
      const step = Math.max(1, Math.floor((end - start) / 256));
      let samplesRead = 0;
      for (let j = start; j < end; j += step) {
        const v = Math.abs(channelData[j]);
        sumSq += v * v;
        if (v > localMax) localMax = v;
        samplesRead += 1;
      }
      const rms = samplesRead > 0 ? Math.sqrt(sumSq / samplesRead) : 0;
      const mixed = rms * 0.65 + localMax * 0.35;
      peaks[i] = mixed;
      if (mixed > maxPeak) maxPeak = mixed;
    }

    if (maxPeak > 0) {
      for (let i = 0; i < count; i += 1) {
        peaks[i] = Math.max(0.08, Math.min(1, peaks[i] / maxPeak));
      }
    }
    return { peaks, duration: audioBuffer.duration };
  } finally {
    ctx.close().catch(() => {});
  }
}

export function createAudioTrimEditor({
  src,
  file = null,
  filename = 'Audio track',
  size = 0,
  theme,
  startSec = null,
  endSec = null,
  onRangeChange,
  onDurationReady,
}) {
  let duration = 0;
  let start = 0;
  let end = 0;
  let peaks = buildFallbackPeaks(filename);
  let peaksMode = 'loading'; // loading | real | fallback
  let isPlayingSelection = false;
  let loopEnabled = false;
  let rafId = null;
  let dragState = null;
  let destroyed = false;

  const audioEl = el('audio', {
    src,
    preload: 'metadata',
    className: 'hidden',
  });

  const canvas = el('canvas', {
    className: 'block h-full w-full',
  });

  const leftMask = el('div', {
    className: 'pointer-events-none absolute bottom-0 left-0 top-0 bg-neutral-900/10 dark:bg-black/55',
    style: { width: '0%' },
  });

  const rightMask = el('div', {
    className: 'pointer-events-none absolute bottom-0 right-0 top-0 bg-neutral-900/10 dark:bg-black/55',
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
      className:
        'absolute bottom-0 top-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-l-md bg-violet-600 shadow-lg transition-colors hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400',
      style: { touchAction: 'none' },
      title: 'Drag to set start time',
    },
    el('span', { className: 'h-7 w-0.5 rounded-full bg-white/90' })
  );

  const endHandle = el(
    'div',
    {
      dataset: { handle: 'end' },
      className:
        'absolute bottom-0 top-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center rounded-r-md bg-violet-600 shadow-lg transition-colors hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400',
      style: { touchAction: 'none' },
      title: 'Drag to set end time',
    },
    el('span', { className: 'h-7 w-0.5 rounded-full bg-white/90' })
  );

  const selectionBand = el('div', {
    dataset: { handle: 'move' },
    className:
      'absolute bottom-0 top-0 z-10 cursor-grab border-y-2 border-violet-500 bg-violet-500/10 active:cursor-grabbing dark:border-violet-400 dark:bg-violet-500/15',
    style: { left: '0%', width: '100%', touchAction: 'none' },
    title: 'Drag to slide selected segment',
  });

  const waveWrap = el(
    'div',
    {
      className:
        'relative h-28 w-full cursor-pointer select-none overflow-hidden rounded-lg border border-neutral-200 bg-white sm:h-32 dark:border-carbon-700 dark:bg-carbon-900',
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

  const startLabel = el('span', { className: 'font-mono text-[11px] font-medium tabular-nums text-violet-600 dark:text-violet-300' }, 'Start: 00:00.0');
  const selLabel = el('span', { className: 'font-mono text-[11px] font-medium tabular-nums text-neutral-900 dark:text-neutral-100' }, 'Selection: 00:00.0');
  const endLabel = el('span', { className: 'font-mono text-[11px] font-medium tabular-nums text-violet-600 dark:text-violet-300' }, 'End: 00:00.0');

  const modeHint = el(
    'span',
    { className: 'text-[10px] text-neutral-500 dark:text-neutral-400' },
    'Loading waveform...'
  );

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
        updateOverlayAndCanvas();
        emitRange();
      },
    },
    'Reset'
  );

  const container = el(
    'div',
    {
      className:
        'flex w-full select-none flex-col gap-4 rounded-xl border border-neutral-200 bg-neutral-50 p-4 sm:p-5 dark:border-carbon-700 dark:bg-carbon-950',
    },
    el(
      'div',
      { className: 'flex items-center justify-between gap-3' },
      el(
        'div',
        { className: 'flex min-w-0 items-center gap-3' },
        el(
          'div',
          { className: `flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${theme.badgeClass}` },
          icon('Scissors', 'h-4 w-4')
        ),
        el(
          'div',
          { className: 'min-w-0' },
          el('div', { className: 'truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100' }, filename),
          el('div', { className: 'font-mono text-[11px] text-neutral-500 dark:text-neutral-400' }, size > 0 ? formatBytes(size) : 'Audio track')
        )
      ),
      modeHint
    ),
    waveWrap,
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2 px-0.5' },
      startLabel,
      selLabel,
      endLabel
    ),
    el(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3.5 dark:border-neutral-800' },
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
    ),
    audioEl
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

  function drawWaveform() {
    const rect = waveWrap.getBoundingClientRect();
    const cssW = Math.max(120, Math.floor(rect.width));
    const cssH = Math.max(80, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const startRatio = duration > 0 ? start / duration : 0;
    const endRatio = duration > 0 ? end / duration : 1;

    const totalBars = peaks.length;
    const slotW = cssW / totalBars;
    const barW = Math.max(1.5, slotW * 0.62);
    const midY = cssH / 2;
    const maxBarH = cssH - 18;

    const isDark = document.documentElement.classList.contains('dark');
    const activeBarColor = isDark ? '#a78bfa' : '#7c3aed';
    const inactiveBarColor = isDark ? '#3a3a46' : '#d4d4dc';

    for (let i = 0; i < totalBars; i += 1) {
      const posRatio = (i + 0.5) / totalBars;
      const inRange = posRatio >= startRatio && posRatio <= endRatio;
      const h = Math.max(4, peaks[i] * maxBarH);
      const x = i * slotW + (slotW - barW) / 2;
      const y = midY - h / 2;

      ctx.fillStyle = inRange ? activeBarColor : inactiveBarColor;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, barW, h, 2);
      } else {
        ctx.rect(x, y, barW, h);
      }
      ctx.fill();
    }
  }

  function updateClockAndPlayhead() {
    if (duration <= 0) {
      clockEl.textContent = '00:00.0 / 00:00.0';
      playheadEl.style.display = 'none';
      return;
    }
    const cur = Math.max(0, Math.min(duration, Number(audioEl.currentTime) || 0));
    clockEl.textContent = `${formatDuration(cur)} / ${formatDuration(duration)}`;
    playheadEl.style.display = 'block';
    playheadEl.style.left = `${(cur / duration) * 100}%`;
  }

  function updateOverlayAndCanvas() {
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

    drawWaveform();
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
      audioEl.pause();
    } catch {
      // Ignore.
    }
    updatePlayButtonUi();
    updateClockAndPlayhead();
  }

  function tickPlayback() {
    if (destroyed || !isPlayingSelection) return;
    const cur = audioEl.currentTime;
    if (cur >= end - 0.02) {
      if (loopEnabled && duration > 0) {
        audioEl.currentTime = start;
      } else {
        audioEl.currentTime = start;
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
    audioEl.currentTime = Math.max(0, Math.min(duration, start));
    updatePlayButtonUi();
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        stopPlayback();
      });
    }
    rafId = requestAnimationFrame(tickPlayback);
  }

  audioEl.addEventListener('timeupdate', () => {
    if (!isPlayingSelection) {
      updateClockAndPlayhead();
    }
  });

  audioEl.addEventListener('ended', () => {
    if (isPlayingSelection && loopEnabled && duration > 0) {
      audioEl.currentTime = start;
      audioEl.play().catch(() => stopPlayback());
    } else if (isPlayingSelection) {
      stopPlayback();
    }
  });

  function applyDuration(dur) {
    if (!Number.isFinite(dur) || dur <= 0) return;
    const firstLoad = duration === 0;
    duration = dur;
    if (firstLoad) {
      const clamped = clampRange(
        startSec !== null ? startSec : 0,
        endSec !== null ? endSec : duration
      );
      start = clamped.start;
      end = clamped.end;
      if (typeof onDurationReady === 'function') {
        onDurationReady(duration);
      }
      emitRange();
    } else {
      const clamped = clampRange(start, end);
      start = clamped.start;
      end = clamped.end;
    }
    updateOverlayAndCanvas();
  }

  audioEl.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
      applyDuration(audioEl.duration);
    }
  });

  function clientXToTime(clientX) {
    const rect = waveWrap.getBoundingClientRect();
    if (rect.width <= 0 || duration <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  }

  waveWrap.addEventListener('pointerdown', (e) => {
    if (duration <= 0) return;
    e.preventDefault();
    const targetHandle = e.target?.closest?.('[data-handle]')?.dataset?.handle || null;

    if (!targetHandle) {
      // Clicking outside the selection jumps the playhead there.
      const seekTime = clientXToTime(e.clientX);
      try {
        audioEl.currentTime = seekTime;
      } catch {
        // Ignore seek failures.
      }
      updateClockAndPlayhead();
      return;
    }

    dragState = {
      handle: targetHandle,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      initStart: start,
      initEnd: end,
      widthPx: Math.max(1, waveWrap.getBoundingClientRect().width),
    };

    try {
      waveWrap.setPointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
  });

  waveWrap.addEventListener('pointermove', (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId || duration <= 0) return;
    e.preventDefault();

    const dt = ((e.clientX - dragState.startClientX) / dragState.widthPx) * duration;
    const minGap = getMinGap();

    if (dragState.handle === 'start') {
      const nextStart = Math.max(0, Math.min(dragState.initEnd - minGap, dragState.initStart + dt));
      start = Number(nextStart.toFixed(2));
      if (isPlayingSelection && audioEl.currentTime < start) {
        audioEl.currentTime = start;
      }
    } else if (dragState.handle === 'end') {
      const nextEnd = Math.min(duration, Math.max(dragState.initStart + minGap, dragState.initEnd + dt));
      end = Number(nextEnd.toFixed(2));
    } else if (dragState.handle === 'move') {
      const span = dragState.initEnd - dragState.initStart;
      const nextStart = Math.max(0, Math.min(duration - span, dragState.initStart + dt));
      start = Number(nextStart.toFixed(2));
      end = Number((nextStart + span).toFixed(2));
    }

    updateOverlayAndCanvas();
    emitRange();
  });

  const endDrag = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    try {
      waveWrap.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
    dragState = null;
  };

  waveWrap.addEventListener('pointerup', endDrag);
  waveWrap.addEventListener('pointercancel', endDrag);

  async function loadRealWaveform() {
    try {
      let arrayBuffer = null;
      if (file && file.size > 0 && file.size <= MAX_DECODE_BYTES) {
        arrayBuffer = await file.arrayBuffer();
      } else if (!file && src && size > 0 && size <= MAX_DECODE_BYTES) {
        const res = await fetch(src);
        if (!res.ok) throw new Error('Preview fetch failed');
        arrayBuffer = await res.arrayBuffer();
      } else {
        peaksMode = 'fallback';
        modeHint.textContent = 'Timeline mode';
        drawWaveform();
        return;
      }

      if (destroyed) return;
      const decoded = await decodePeaksFromArrayBuffer(arrayBuffer, BAR_COUNT);
      if (destroyed) return;
      peaks = decoded.peaks;
      peaksMode = 'real';
      modeHint.textContent = 'Drag handles to trim';
      if (duration === 0 && decoded.duration > 0) {
        applyDuration(decoded.duration);
      } else {
        drawWaveform();
      }
    } catch {
      if (destroyed) return;
      peaksMode = 'fallback';
      modeHint.textContent = 'Timeline mode';
      drawWaveform();
    }
  }

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed) drawWaveform();
    });
    resizeObserver.observe(waveWrap);
  }

  let themeObserver = null;
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (!destroyed) drawWaveform();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  requestAnimationFrame(() => {
    drawWaveform();
    loadRealWaveform();
  });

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
      updateOverlayAndCanvas();
    },
    getAudioElement() {
      return audioEl;
    },
    destroy() {
      destroyed = true;
      stopPlayback();
      if (resizeObserver) resizeObserver.disconnect();
      if (themeObserver) themeObserver.disconnect();
    },
  };
}
