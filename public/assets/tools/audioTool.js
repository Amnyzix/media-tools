import { el, formatBytes, formatDuration, formatTimeInput } from '../dom.js';
import { createAudioTrimEditor, parseTimecodeClient } from './audioTrimEditor.js';

const AUDIO_FORMATS = [
  { value: 'mp3', label: 'MP3', hint: 'Universal', lossless: false },
  { value: 'wav', label: 'WAV', hint: 'Lossless', lossless: true },
  { value: 'flac', label: 'FLAC', hint: 'Lossless', lossless: true },
  { value: 'ogg', label: 'OGG', hint: 'Vorbis', lossless: false },
  { value: 'm4a', label: 'M4A', hint: 'AAC', lossless: false },
  { value: 'opus', label: 'OPUS', hint: 'Compact', lossless: false },
];

const BITRATES = ['64k', '96k', '128k', '160k', '192k', '256k', '320k'];

function computeEstimateText(durationSec, fmtMeta, bitrate) {
  const duration = Number(durationSec || 0);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const parts = [`Duration: ${formatDuration(duration)}`];
  if (!fmtMeta.lossless) {
    const kbps = Number.parseInt(bitrate, 10);
    if (Number.isFinite(kbps) && kbps > 0) {
      const estBytes = ((kbps * 1000) / 8) * duration;
      parts.push(`Est. size: ~${formatBytes(estBytes)}`);
    }
  }
  return parts;
}

function renderEstimateLine(theme, durationSec, fmtMeta, bitrate) {
  const parts = computeEstimateText(durationSec, fmtMeta, bitrate);
  if (!parts) return null;
  return el(
    'div',
    {
      className: `flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-mono text-xs text-neutral-700 dark:text-neutral-200 ${theme.softBannerClass}`,
    },
    parts.map((text) => el('span', {}, text))
  );
}

function renderFormatAndBitrate(tool, state, { segmentDuration = null } = {}) {
  const theme = tool.theme;
  const selectedFmt = state.options.format || 'mp3';
  const selectedBitrate = state.options.bitrate || '192k';
  state.options.format = selectedFmt;
  state.options.bitrate = selectedBitrate;

  const fmtMeta = AUDIO_FORMATS.find((f) => f.value === selectedFmt) || AUDIO_FORMATS[0];
  const effectiveDuration = segmentDuration !== null ? segmentDuration : state.mediaMeta?.duration;
  const estimateEl = renderEstimateLine(theme, effectiveDuration, fmtMeta, selectedBitrate);

  return {
    fmtMeta,
    selectedBitrate,
    estimateEl,
    element: el(
      'div',
      { className: 'space-y-4' },
      el(
        'div',
        {},
        el('span', { className: 'mls-label' }, 'Output format'),
        el(
          'div',
          { className: 'grid grid-cols-3 gap-2' },
          AUDIO_FORMATS.map((fmt) => {
            const active = selectedFmt === fmt.value;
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
                  state.options.format = fmt.value;
                  state.rerenderControls();
                },
              },
              el('span', { className: 'text-sm font-semibold' }, fmt.label),
              el(
                'span',
                {
                  className: `mt-0.5 text-[10px] ${
                    active ? theme.chipHintActiveClass : 'text-neutral-500 dark:text-neutral-400'
                  }`,
                },
                fmt.hint
              )
            );
          })
        )
      ),
      fmtMeta.lossless
        ? el(
            'div',
            { className: `rounded-xl border px-3.5 py-2.5 text-xs text-neutral-700 dark:text-neutral-200 ${theme.softBannerClass}` },
            `${fmtMeta.label} is lossless, so bitrate selection is not required.`
          )
        : el(
            'div',
            {},
            el('span', { className: 'mls-label' }, 'Bitrate'),
            el(
              'div',
              { className: 'flex flex-wrap gap-2' },
              BITRATES.map((br) => {
                const active = selectedBitrate === br;
                return el(
                  'button',
                  {
                    type: 'button',
                    className: `mls-chip font-mono text-xs ${active ? theme.chipActiveClass : theme.chipHoverClass}`,
                    onClick: () => {
                      state.options.bitrate = br;
                      state.rerenderControls();
                    },
                  },
                  br
                );
              })
            )
          ),
      estimateEl
    ),
  };
}

function getSingleAudioSource(state) {
  if (state.chainedSource?.jobId && state.chainedSource.kind === 'audio') {
    return {
      src: `/api/jobs/${encodeURIComponent(state.chainedSource.jobId)}/preview`,
      file: null,
      filename: state.chainedSource.filename || 'Audio track',
      size: state.chainedSource.size || 0,
    };
  }
  if (state.files?.length === 1 && state.filePreviews?.[0]) {
    return {
      src: state.filePreviews[0],
      file: state.files[0],
      filename: state.files[0].name || 'Audio track',
      size: state.files[0].size || 0,
    };
  }
  return null;
}

export function createAudioControls(tool, state) {
  if (tool.action === 'convert' || tool.action === 'extract') {
    return renderFormatAndBitrate(tool, state).element;
  }

  const theme = tool.theme;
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
    placeholder: state.mediaMeta?.duration ? formatTimeInput(state.mediaMeta.duration) : '00:30',
    value: state.options.end || '',
    className: `mls-input font-mono ${theme.focusInputClass}`,
  });

  const parsedStart = parseTimecodeClient(state.options.start);
  const parsedEnd = parseTimecodeClient(state.options.end);
  const initialSegDuration =
    parsedStart !== null && parsedEnd !== null && parsedEnd > parsedStart
      ? parsedEnd - parsedStart
      : state.mediaMeta?.duration || null;

  const fmtSection = renderFormatAndBitrate(tool, state, { segmentDuration: initialSegDuration });

  const updateEstimateLive = (segDur) => {
    if (!fmtSection.estimateEl || !Number.isFinite(segDur) || segDur <= 0) return;
    const parts = computeEstimateText(segDur, fmtSection.fmtMeta, fmtSection.selectedBitrate);
    if (!parts) return;
    fmtSection.estimateEl.replaceChildren(...parts.map((text) => el('span', {}, text)));
  };

  let trimEditor = state.getExistingTrimEditor?.() || null;
  const audioSource = getSingleAudioSource(state);

  const wireEditorCallbacks = {
    onDurationReady: (dur) => {
      state.setMediaMeta?.({ duration: dur, width: null, height: null });
    },
    onRangeChange: ({ start, end }) => {
      const sFmt = formatTimeInput(start);
      const eFmt = formatTimeInput(end);
      state.options.start = sFmt;
      state.options.end = eFmt;
      const refs = state.getTrimInputRefs?.();
      if (refs?.startInput) refs.startInput.value = sFmt;
      if (refs?.endInput) refs.endInput.value = eFmt;
      const segDur = Math.max(0, end - start);
      refs?.updateEstimate?.(segDur);
    },
  };

  state.setTrimInputRefs?.({ startInput, endInput, updateEstimate: updateEstimateLive });

  if (audioSource && state.previewSlot) {
    if (!trimEditor) {
      trimEditor = createAudioTrimEditor({
        src: audioSource.src,
        file: audioSource.file,
        filename: audioSource.filename,
        size: audioSource.size,
        theme,
        startSec: parsedStart,
        endSec: parsedEnd,
        onDurationReady: (dur) => {
          wireEditorCallbacks.onDurationReady(dur);
        },
        onRangeChange: (range) => {
          wireEditorCallbacks.onRangeChange(range);
        },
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
      updateEstimateLive(e - s);
    } else if (s !== null && e !== null && e > s) {
      updateEstimateLive(e - s);
    }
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
    const mediaEl = trimEditor?.getAudioElement?.() || state.getMediaElement?.();
    if (!mediaEl || !Number.isFinite(mediaEl.currentTime)) return;
    const formatted = formatTimeInput(mediaEl.currentTime);
    if (target === 'start') {
      state.options.start = formatted;
      startInput.value = formatted;
    } else {
      state.options.end = formatted;
      endInput.value = formatted;
    }
    pushInputsToEditor();
  };

  return el(
    'div',
    { className: 'space-y-4' },
    el(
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
    ),
    fmtSection.element
  );
}

export function appendAudioOptions(target, tool, options) {
  const assign = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    if (target instanceof FormData) {
      target.append(k, String(v));
    } else {
      target[k] = v;
    }
  };

  if (tool.action === 'convert' || tool.action === 'extract') {
    assign('format', options.format || 'mp3');
    assign('bitrate', options.bitrate || '192k');
  } else if (tool.action === 'trim') {
    if (!options.end) {
      throw new Error('Specify an end time for the trimmed segment.');
    }
    assign('start', options.start || '0');
    assign('end', options.end);
    assign('format', options.format || 'mp3');
    assign('bitrate', options.bitrate || '192k');
  }
}
