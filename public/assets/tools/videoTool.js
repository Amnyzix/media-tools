import { el, formatDuration, formatTimeInput } from '../dom.js';
import { createVideoTrimEditor, parseTimecodeClient } from './videoTrimEditor.js';

const TARGET_MB_PRESETS = ['8', '25', '50', '100'];
const GIF_FPS_PRESETS = [10, 12, 15, 20, 24];
const GIF_WIDTH_PRESETS = [320, 480, 640, 720];

function renderVideoMetaPill(theme, mediaMeta) {
  if (!mediaMeta) return null;
  const parts = [];
  if (mediaMeta.width && mediaMeta.height) {
    parts.push(`${mediaMeta.width}x${mediaMeta.height}`);
  }
  if (mediaMeta.duration > 0) {
    parts.push(formatDuration(mediaMeta.duration));
  }
  if (parts.length === 0) return null;
  return el(
    'div',
    {
      className: `flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-mono text-xs text-neutral-700 dark:text-neutral-200 ${theme.softBannerClass}`,
    },
    parts.map((p) => el('span', {}, p))
  );
}

function getSingleVideoSource(state) {
  if (state.chainedSource?.jobId && state.chainedSource.kind === 'video') {
    return {
      src: `/api/jobs/${encodeURIComponent(state.chainedSource.jobId)}/preview`,
      filename: state.chainedSource.filename || 'Video',
      size: state.chainedSource.size || 0,
    };
  }
  if (state.files?.length === 1 && state.filePreviews?.[0]) {
    return {
      src: state.filePreviews[0],
      filename: state.files[0].name || 'Video',
      size: state.files[0].size || 0,
    };
  }
  return null;
}

function computeTargetBitrateInfo(targetMbRaw, durationSec) {
  const targetMb = Number(targetMbRaw);
  if (!Number.isFinite(targetMb) || targetMb <= 0 || !durationSec || durationSec <= 0) {
    return null;
  }
  const totalKbps = (targetMb * 8192 * 0.96) / durationSec;
  const audioKbps = totalKbps < 400 ? 64 : totalKbps < 900 ? 96 : 128;
  const videoKbps = Math.floor(totalKbps - audioKbps);
  if (videoKbps < 80) {
    const minMb = (((80 + audioKbps) * durationSec) / (8192 * 0.96)).toFixed(2);
    return {
      ok: false,
      text: `Too small for ${formatDuration(durationSec)}. Minimum recommended: ${minMb} MB.`,
    };
  }
  return {
    ok: true,
    text: `Est. video bitrate: ~${videoKbps} kbps (2-pass H.264 + ${audioKbps}k AAC)`,
  };
}

export function createVideoControls(tool, state) {
  const theme = tool.theme;

  if (tool.action === 'convert') {
    const format = state.options.format || 'mp4';
    state.options.format = format;

    return el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        { className: 'space-y-2' },
        el('span', { className: 'mls-label' }, 'Target container & codec'),
        el(
          'div',
          { className: 'grid grid-cols-1 gap-2' },
          [
            { value: 'mp4', title: 'MP4 (H.264 / AAC)', desc: 'Best compatibility across devices and browsers.' },
            { value: 'webm', title: 'WebM (VP9 / Opus)', desc: 'Efficient modern web format with smaller files.' },
          ].map((item) => {
            const active = format === item.value;
            return el(
              'button',
              {
                type: 'button',
                className: `rounded-xl border p-3.5 text-left transition-colors ${
                  active
                    ? theme.chipActiveClass
                    : `border-neutral-200 bg-neutral-50 text-neutral-800 dark:border-carbon-700 dark:bg-carbon-850 dark:text-neutral-200 ${theme.chipHoverClass}`
                }`,
                'aria-pressed': active ? 'true' : 'false',
                onClick: () => {
                  state.options.format = item.value;
                  state.rerenderControls();
                },
              },
              el('div', { className: 'text-sm font-semibold' }, item.title),
              el(
                'div',
                {
                  className: `mt-0.5 text-xs ${
                    active ? theme.chipHintActiveClass : 'text-neutral-500 dark:text-neutral-400'
                  }`,
                },
                item.desc
              )
            );
          })
        )
      ),
      renderVideoMetaPill(theme, state.mediaMeta)
    );
  }

  if (tool.action === 'compress') {
    const mode = state.options.mode || 'preset';
    const preset = state.options.preset || '720p';
    state.options.mode = mode;
    state.options.preset = preset;

    const modeTabs = el(
      'div',
      { className: 'grid grid-cols-2 gap-2' },
      [
        { value: 'preset', label: 'Quality preset' },
        { value: 'target', label: 'Target size (MB)' },
      ].map((m) => {
        const active = mode === m.value;
        return el(
          'button',
          {
            type: 'button',
            className: `mls-chip ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
            'aria-pressed': active ? 'true' : 'false',
            onClick: () => {
              state.options.mode = m.value;
              state.rerenderControls();
            },
          },
          m.label
        );
      })
    );

    if (mode === 'target') {
      const bitrateInfoEl = el('div', { className: 'hidden rounded-xl border px-3.5 py-2.5 text-xs' }, '');

      const updateBitrateNotice = () => {
        const info = computeTargetBitrateInfo(state.options.targetSizeMb, state.mediaMeta?.duration || 0);
        if (!info) {
          bitrateInfoEl.classList.add('hidden');
          return;
        }
        bitrateInfoEl.classList.remove('hidden');
        bitrateInfoEl.textContent = info.text;
        bitrateInfoEl.className = info.ok
          ? `rounded-xl border px-3.5 py-2.5 font-mono text-xs text-neutral-700 dark:text-neutral-200 ${theme.softBannerClass}`
          : 'rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300';
      };

      const targetInput = el('input', {
        type: 'number',
        min: '0.5',
        step: '0.5',
        placeholder: 'e.g. 25',
        value: state.options.targetSizeMb || '',
        className: `mls-input font-mono ${theme.focusInputClass}`,
        onInput: (e) => {
          state.options.targetSizeMb = e.target.value.trim();
          updateBitrateNotice();
        },
      });

      updateBitrateNotice();

      return el(
        'div',
        { className: 'space-y-4' },
        el('div', {}, el('span', { className: 'mls-label' }, 'Compression mode'), modeTabs),
        el(
          'div',
          { className: 'space-y-2' },
          el('span', { className: 'mls-label' }, 'Quick target size'),
          el(
            'div',
            { className: 'grid grid-cols-4 gap-2' },
            TARGET_MB_PRESETS.map((mb) => {
              const active = String(state.options.targetSizeMb || '') === mb;
              return el(
                'button',
                {
                  type: 'button',
                  className: `mls-chip font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
                  onClick: () => {
                    state.options.targetSizeMb = mb;
                    state.rerenderControls();
                  },
                },
                `${mb} MB`
              );
            })
          )
        ),
        el(
          'label',
          { className: 'block' },
          el('span', { className: 'mls-label' }, 'Target file size (MB)'),
          targetInput
        ),
        bitrateInfoEl,
        renderVideoMetaPill(theme, state.mediaMeta)
      );
    }

    return el(
      'div',
      { className: 'space-y-4' },
      el('div', {}, el('span', { className: 'mls-label' }, 'Compression mode'), modeTabs),
      el(
        'div',
        { className: 'space-y-2' },
        el('span', { className: 'mls-label' }, 'Preset'),
        el(
          'div',
          { className: 'grid grid-cols-1 gap-2' },
          [
            { value: 'light', title: 'Light', desc: 'Smallest file, max 1280px wide, 96k AAC.' },
            { value: '720p', title: '720p HD', desc: 'Balanced quality and size, 128k AAC.' },
            { value: '1080p', title: '1080p Full HD', desc: 'Crisp quality, moderate size, 128k AAC.' },
          ].map((p) => {
            const active = preset === p.value;
            return el(
              'button',
              {
                type: 'button',
                className: `rounded-xl border p-3 text-left transition-colors ${
                  active
                    ? theme.chipActiveClass
                    : `border-neutral-200 bg-neutral-50 text-neutral-800 dark:border-carbon-700 dark:bg-carbon-850 dark:text-neutral-200 ${theme.chipHoverClass}`
                }`,
                'aria-pressed': active ? 'true' : 'false',
                onClick: () => {
                  state.options.preset = p.value;
                  state.rerenderControls();
                },
              },
              el('div', { className: 'text-sm font-semibold' }, p.title),
              el(
                'div',
                {
                  className: `mt-0.5 text-xs ${
                    active ? theme.chipHintActiveClass : 'text-neutral-500 dark:text-neutral-400'
                  }`,
                },
                p.desc
              )
            );
          })
        )
      ),
      renderVideoMetaPill(theme, state.mediaMeta)
    );
  }

  // Trim Video & Video to GIF share the interactive video timeline editor.
  const isGif = tool.action === 'gif';
  const accentKey = isGif ? 'fuchsia' : 'cyan';

  if (state.options.start === undefined) state.options.start = '00:00';
  if (state.options.end === undefined) {
    state.options.end = state.mediaMeta?.duration ? formatTimeInput(state.mediaMeta.duration) : '';
  }

  const startInput = el('input', {
    type: 'text',
    placeholder: '00:00',
    value: state.options.start || '',
    className: `mls-input font-mono ${theme.focusInputClass}`,
  });

  const endInput = el('input', {
    type: 'text',
    placeholder: state.mediaMeta?.duration ? formatTimeInput(state.mediaMeta.duration) : '00:10',
    value: state.options.end || '',
    className: `mls-input font-mono ${theme.focusInputClass}`,
  });

  const segmentPill = el(
    'div',
    {
      className: `flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-mono text-xs text-neutral-700 dark:text-neutral-200 ${theme.softBannerClass}`,
    },
    ''
  );

  const updateSegmentPill = () => {
    const s = parseTimecodeClient(state.options.start);
    const e = parseTimecodeClient(state.options.end);
    const segDur = s !== null && e !== null && e > s ? e - s : state.mediaMeta?.duration || 0;
    const parts = [];
    if (segDur > 0) parts.push(`Segment: ${formatDuration(segDur)}`);
    if (isGif) {
      parts.push(`${state.options.fps ?? 12} fps / ${state.options.width ?? 480}px`);
    } else if (state.mediaMeta?.width && state.mediaMeta?.height) {
      parts.push(`${state.mediaMeta.width}x${state.mediaMeta.height}`);
    }
    if (parts.length === 0) {
      segmentPill.classList.add('hidden');
    } else {
      segmentPill.classList.remove('hidden');
      segmentPill.replaceChildren(...parts.map((t) => el('span', {}, t)));
    }
  };

  let trimEditor = state.getExistingTrimEditor?.() || null;
  const videoSource = getSingleVideoSource(state);

  const callbacks = {
    onMetadataReady: (meta) => {
      state.setMediaMeta?.(meta);
      const refs = state.getTrimInputRefs?.();
      refs?.updatePill?.();
    },
    onRangeChange: ({ start, end }) => {
      const sFmt = formatTimeInput(start);
      const eFmt = formatTimeInput(end);
      state.options.start = sFmt;
      state.options.end = eFmt;
      const refs = state.getTrimInputRefs?.();
      if (refs?.startInput) refs.startInput.value = sFmt;
      if (refs?.endInput) refs.endInput.value = eFmt;
      refs?.updatePill?.();
    },
  };

  state.setTrimInputRefs?.({ startInput, endInput, updatePill: updateSegmentPill });

  if (videoSource && state.previewSlot) {
    if (!trimEditor) {
      trimEditor = createVideoTrimEditor({
        src: videoSource.src,
        filename: videoSource.filename,
        theme,
        accentKey,
        startSec: parseTimecodeClient(state.options.start),
        endSec: parseTimecodeClient(state.options.end),
        onMetadataReady: (meta) => callbacks.onMetadataReady(meta),
        onRangeChange: (range) => callbacks.onRangeChange(range),
      });
      state.setTrimEditor?.(trimEditor);
    }
    state.previewSlot.appendChild(trimEditor.element);
  }

  const pushInputsToEditor = () => {
    const s = parseTimecodeClient(state.options.start);
    const e = parseTimecodeClient(state.options.end);
    if (trimEditor && s !== null && e !== null && e > s) {
      trimEditor.setRange(s, e);
    }
    updateSegmentPill();
  };

  startInput.addEventListener('input', (e) => {
    state.options.start = e.target.value.trim();
    pushInputsToEditor();
  });

  endInput.addEventListener('input', (e) => {
    state.options.end = e.target.value.trim();
    pushInputsToEditor();
  });

  const setFromPlayback = (target) => {
    const v = trimEditor?.getVideoElement?.() || state.getMediaElement?.();
    if (!v || !Number.isFinite(v.currentTime)) return;
    const formatted = formatTimeInput(v.currentTime);
    if (target === 'start') {
      state.options.start = formatted;
      startInput.value = formatted;
    } else {
      state.options.end = formatted;
      endInput.value = formatted;
    }
    pushInputsToEditor();
  };

  const segmentInputs = el(
    'div',
    { className: 'grid grid-cols-1 gap-3 sm:grid-cols-2' },
    el(
      'div',
      {},
      el(
        'div',
        { className: 'mb-1.5 flex items-center justify-between' },
        el('span', { className: 'mls-label mb-0' }, 'Start time'),
        el(
          'button',
          {
            type: 'button',
            className: `text-xs font-medium underline underline-offset-2 transition-colors ${theme.accentTextClass}`,
            onClick: () => setFromPlayback('start'),
          },
          'Use current time'
        )
      ),
      startInput
    ),
    el(
      'div',
      {},
      el(
        'div',
        { className: 'mb-1.5 flex items-center justify-between' },
        el('span', { className: 'mls-label mb-0' }, 'End time'),
        el(
          'button',
          {
            type: 'button',
            className: `text-xs font-medium underline underline-offset-2 transition-colors ${theme.accentTextClass}`,
            onClick: () => setFromPlayback('end'),
          },
          'Use current time'
        )
      ),
      endInput
    )
  );

  updateSegmentPill();

  if (!isGif) {
    const mode = state.options.mode || 'fast';
    state.options.mode = mode;

    return el(
      'div',
      { className: 'space-y-4' },
      segmentInputs,
      el(
        'div',
        { className: 'space-y-2' },
        el('span', { className: 'mls-label' }, 'Cut mode'),
        el(
          'div',
          { className: 'grid grid-cols-1 gap-2' },
          [
            { value: 'fast', title: 'Fast (-c copy)', desc: 'Instant cut with zero re-encoding. Snaps to keyframes.' },
            { value: 'precise', title: 'Precise (re-encode)', desc: 'Frame-accurate cut with clean H.264/AAC output.' },
          ].map((m) => {
            const active = mode === m.value;
            return el(
              'button',
              {
                type: 'button',
                className: `rounded-xl border p-3 text-left transition-colors ${
                  active
                    ? theme.chipActiveClass
                    : `border-neutral-200 bg-neutral-50 text-neutral-800 dark:border-carbon-700 dark:bg-carbon-850 dark:text-neutral-200 ${theme.chipHoverClass}`
                }`,
                'aria-pressed': active ? 'true' : 'false',
                onClick: () => {
                  state.options.mode = m.value;
                  state.rerenderControls();
                },
              },
              el('div', { className: 'text-sm font-semibold' }, m.title),
              el(
                'div',
                {
                  className: `mt-0.5 text-xs ${
                    active ? theme.chipHintActiveClass : 'text-neutral-500 dark:text-neutral-400'
                  }`,
                },
                m.desc
              )
            );
          })
        )
      ),
      segmentPill
    );
  }

  // Video to GIF
  const fps = Number(state.options.fps ?? 12);
  const width = Number(state.options.width ?? 480);
  state.options.fps = fps;
  state.options.width = width;

  const fpsInput = el('input', {
    type: 'number',
    min: '5',
    max: '30',
    value: String(fps),
    className: `mls-input font-mono ${theme.focusInputClass}`,
    onInput: (e) => {
      state.options.fps = Math.max(5, Math.min(30, Number(e.target.value) || 12));
      updateSegmentPill();
    },
  });

  const widthInput = el('input', {
    type: 'number',
    min: '160',
    max: '1080',
    step: '10',
    value: String(width),
    className: `mls-input font-mono ${theme.focusInputClass}`,
    onInput: (e) => {
      state.options.width = Math.max(160, Math.min(1080, Number(e.target.value) || 480));
      updateSegmentPill();
    },
  });

  return el(
    'div',
    { className: 'space-y-4' },
    segmentInputs,
    el(
      'div',
      { className: 'space-y-2' },
      el('span', { className: 'mls-label' }, 'Frame rate (FPS)'),
      el(
        'div',
        { className: 'grid grid-cols-5 gap-1.5' },
        GIF_FPS_PRESETS.map((val) => {
          const active = fps === val;
          return el(
            'button',
            {
              type: 'button',
              className: `mls-chip px-2 py-1.5 font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
              onClick: () => {
                state.options.fps = val;
                state.rerenderControls();
              },
            },
            String(val)
          );
        })
      ),
      fpsInput
    ),
    el(
      'div',
      { className: 'space-y-2' },
      el('span', { className: 'mls-label' }, 'Width (px)'),
      el(
        'div',
        { className: 'grid grid-cols-4 gap-2' },
        GIF_WIDTH_PRESETS.map((val) => {
          const active = width === val;
          return el(
            'button',
            {
              type: 'button',
              className: `mls-chip px-2 py-1.5 font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
              onClick: () => {
                state.options.width = val;
                state.rerenderControls();
              },
            },
            `${val}px`
          );
        })
      ),
      widthInput
    ),
    segmentPill,
    el(
      'p',
      { className: 'text-[11px] text-neutral-500 dark:text-neutral-400' },
      'Uses 2-pass palette generation (palettegen + paletteuse) for crisp colors and compact size.'
    )
  );
}

export function appendVideoOptions(target, tool, options) {
  const assign = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    if (target instanceof FormData) {
      target.append(k, String(v));
    } else {
      target[k] = v;
    }
  };

  if (tool.action === 'convert') {
    assign('format', options.format || 'mp4');
  } else if (tool.action === 'compress') {
    const mode = options.mode || 'preset';
    assign('mode', mode);
    if (mode === 'target') {
      if (!options.targetSizeMb || Number(options.targetSizeMb) <= 0) {
        throw new Error('Enter a positive target size in MB.');
      }
      assign('targetSizeMb', options.targetSizeMb);
    } else {
      assign('preset', options.preset || '720p');
    }
  } else if (tool.action === 'trim') {
    if (!options.end) {
      throw new Error('Specify an end time for the video segment.');
    }
    assign('start', options.start || '0');
    assign('end', options.end);
    assign('mode', options.mode || 'fast');
  } else if (tool.action === 'gif') {
    assign('fps', options.fps ?? 12);
    assign('width', options.width ?? 480);
    if (options.start) assign('start', options.start);
    if (options.end) assign('end', options.end);
  }
}
