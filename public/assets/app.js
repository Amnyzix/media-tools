import { clear, el, formatBytes, formatDuration, icon, showToast } from './dom.js';
import { createCommandPalette } from './palette.js';
import { appendAudioOptions, createAudioControls } from './tools/audioTool.js';
import { appendImageOptions, createImageControls } from './tools/imageTool.js';
import { appendVideoOptions, createVideoControls } from './tools/videoTool.js';
import { getVisibleToolById, getVisibleToolsForOutputKind, TOOL_GROUPS, VISIBLE_TOOLS } from './tools/registry.js';
import { attachGlobalSmartDrop, classifyFile, submitChainedJob, uploadJobWithProgress } from './uploader.js';

const root = document.getElementById('app');

const state = {
  activeToolId: null, // null = Home card grid, otherwise visible tool id
  homeFilter: 'all', // all | image | audio | video
  files: [],
  filePreviews: [], // parallel array of object URLs for state.files
  chainedSource: null, // { jobId, filename, size, kind }
  options: {},
  phase: 'idle', // idle | uploading | queued | running | completed | failed | cancelled
  uploadProgress: 0,
  jobId: null,
  job: null,
  error: null,
  health: null,
  mediaMeta: null, // { duration, width, height }
  mediaElement: null,
  exifReport: null, // { loading: boolean, items: Array<{ filename, metadata, error }> }
  exifRequestId: 0,
  uploadAbortController: null,
  eventSource: null,
};

let navLinksEl = null;
let mobileNavEl = null;
let themeBtnIconSlot = null;
let mainEl = null;
let controlsSlot = null;
let previewSlot = null;
let activeTrimEditor = null;
let activeTrimInputRefs = null;

function destroyTrimEditor() {
  if (activeTrimEditor) {
    try {
      activeTrimEditor.destroy();
    } catch {
      // Ignore.
    }
    activeTrimEditor = null;
  }
  activeTrimInputRefs = null;
}

function revokeAllPreviews() {
  for (const url of state.filePreviews) {
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore.
      }
    }
  }
  state.filePreviews = [];
}

function closeEventSource() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

async function cleanupServerJobIfUnused(jobId) {
  if (!jobId) return;
  try {
    await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
  } catch {
    // Ignore cleanup errors.
  }
}

function isDarkMode() {
  return document.documentElement.classList.contains('dark');
}

function updateThemeButtonIcon() {
  if (!themeBtnIconSlot) return;
  clear(themeBtnIconSlot);
  themeBtnIconSlot.appendChild(icon(isDarkMode() ? 'Sun' : 'Moon', 'h-5 w-5'));
}

function toggleTheme() {
  const nextDark = !isDarkMode();
  document.documentElement.classList.toggle('dark', nextDark);
  try {
    localStorage.setItem('mls-theme', nextDark ? 'dark' : 'light');
  } catch {
    // Ignore storage failures.
  }
  updateThemeButtonIcon();
}

function resetFiles({ deleteRemote = true } = {}) {
  closeEventSource();
  if (state.uploadAbortController) {
    state.uploadAbortController.abort();
    state.uploadAbortController = null;
  }
  if (deleteRemote && state.jobId && state.phase === 'completed' && !state.job?.downloaded) {
    cleanupServerJobIfUnused(state.jobId);
  }
  revokeAllPreviews();
  destroyTrimEditor();
  state.files = [];
  state.chainedSource = null;
  state.phase = 'idle';
  state.uploadProgress = 0;
  state.jobId = null;
  state.job = null;
  state.error = null;
  state.mediaMeta = null;
  state.mediaElement = null;
  state.exifRequestId += 1;
  state.exifReport = null;
}

function goHome() {
  resetFiles({ deleteRemote: true });
  state.activeToolId = null;
  state.options = {};
  if (window.location.hash !== '#home' && window.location.hash !== '') {
    history.replaceState(null, '', '#home');
  }
  renderAll();
}

function selectTool(toolId, { preserveChained = null, preserveFiles = false } = {}) {
  const nextTool = getVisibleToolById(toolId);
  if (!nextTool) {
    goHome();
    return;
  }

  if (preserveChained) {
    closeEventSource();
    revokeAllPreviews();
    destroyTrimEditor();
    state.files = [];
    state.chainedSource = preserveChained;
    state.phase = 'idle';
    state.error = null;
    state.jobId = null;
    state.job = null;
    state.mediaMeta = null;
    state.mediaElement = null;
  } else if (preserveFiles && state.files.length > 0) {
    closeEventSource();
    destroyTrimEditor();
    state.phase = 'idle';
    state.error = null;
    state.jobId = null;
    state.job = null;
    state.chainedSource = null;
  } else {
    resetFiles({ deleteRemote: true });
  }

  state.activeToolId = nextTool.id;
  state.options = {};
  if (window.location.hash !== `#${nextTool.id}`) {
    history.replaceState(null, '', `#${nextTool.id}`);
  }
  renderAll();
  if (nextTool.action === 'strip-exif' && (state.files.length > 0 || state.chainedSource)) {
    inspectExifForSelection();
  }
}

async function inspectExifForSelection() {
  const tool = getVisibleToolById(state.activeToolId);
  if (!tool || tool.action !== 'strip-exif') return;

  const requestId = ++state.exifRequestId;
  state.exifReport = { loading: true, items: [], totalFiles: state.chainedSource ? 1 : state.files.length };
  if (controlsSlot) renderControls(tool);

  const items = [];
  try {
    if (state.chainedSource?.jobId) {
      const res = await fetch('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceJobId: state.chainedSource.jobId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        items.push({
          filename: data.filename || state.chainedSource.filename,
          metadata: data.metadata || null,
          error: null,
        });
      } else {
        items.push({
          filename: state.chainedSource.filename,
          metadata: null,
          error: data.error || 'Unable to read metadata',
        });
      }
    } else {
      const subset = state.files.slice(0, 10);
      for (const file of subset) {
        if (requestId !== state.exifRequestId) return;
        const formData = new FormData();
        formData.append('files', file, file.name);
        try {
          const res = await fetch('/api/probe', { method: 'POST', body: formData });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            items.push({
              filename: file.name,
              metadata: data.metadata || null,
              error: null,
            });
          } else {
            items.push({
              filename: file.name,
              metadata: null,
              error: data.error || 'Unable to read metadata',
            });
          }
        } catch {
          items.push({
            filename: file.name,
            metadata: null,
            error: 'Unable to inspect file',
          });
        }
      }
    }
  } finally {
    if (requestId === state.exifRequestId) {
      state.exifReport = {
        loading: false,
        items,
        totalFiles: state.chainedSource ? 1 : state.files.length,
      };
      if (controlsSlot) renderControls(tool);
    }
  }
}

function makePreviewUrl(file) {
  const kind = classifyFile(file);
  if (kind === 'image' || kind === 'audio' || kind === 'video') {
    try {
      return URL.createObjectURL(file);
    } catch {
      return null;
    }
  }
  return null;
}

function loadFiles(newFiles, { append = false } = {}) {
  const tool = getVisibleToolById(state.activeToolId);
  const arr = Array.from(newFiles || []).filter(Boolean);
  if (arr.length === 0) return;

  if (append && tool?.multiple && state.files.length > 0 && !state.chainedSource) {
    for (const file of arr) {
      state.files.push(file);
      state.filePreviews.push(makePreviewUrl(file));
    }
    delete state.options.cropRect;
    delete state.options.naturalSize;
    state.phase = 'idle';
    state.error = null;
    renderMain();
    if (tool.action === 'strip-exif') {
      inspectExifForSelection();
    }
    return;
  }

  resetFiles({ deleteRemote: true });
  state.files = tool && !tool.multiple ? [arr[0]] : arr;
  state.filePreviews = state.files.map(makePreviewUrl);
  state.options = {};
  renderMain();
  if (tool?.action === 'strip-exif') {
    inspectExifForSelection();
  }
}

function removeFileAt(index) {
  if (index < 0 || index >= state.files.length) return;
  const preview = state.filePreviews[index];
  if (preview) {
    try {
      URL.revokeObjectURL(preview);
    } catch {
      // Ignore.
    }
  }
  state.files.splice(index, 1);
  state.filePreviews.splice(index, 1);
  delete state.options.cropRect;
  delete state.options.naturalSize;
  renderMain();
  if (state.files.length > 0 && getVisibleToolById(state.activeToolId)?.action === 'strip-exif') {
    inspectExifForSelection();
  }
}

function handleSmartDrop(droppedFiles) {
  const kinds = droppedFiles.map(classifyFile);
  const videoFiles = droppedFiles.filter((_, i) => kinds[i] === 'video');
  const audioFiles = droppedFiles.filter((_, i) => kinds[i] === 'audio');
  const imageFiles = droppedFiles.filter((_, i) => kinds[i] === 'image');

  const currentTool = getVisibleToolById(state.activeToolId);

  if (videoFiles.length > 0) {
    if (currentTool?.inputKind !== 'video') {
      selectTool('video-compress');
    }
    loadFiles([videoFiles[0]]);
    showToast({
      title: 'Video loaded',
      message: `Opened in ${getVisibleToolById(state.activeToolId)?.title || 'Compress Video'}.`,
    });
    return;
  }

  if (audioFiles.length > 0) {
    if (currentTool?.inputKind !== 'audio') {
      selectTool('audio-convert');
    }
    loadFiles([audioFiles[0]]);
    showToast({
      title: 'Audio loaded',
      message: `Opened in ${getVisibleToolById(state.activeToolId)?.title || 'Convert Audio'}.`,
    });
    return;
  }

  if (imageFiles.length > 0) {
    const isAdding = Boolean(
      currentTool?.multiple &&
        currentTool.inputKind === 'image' &&
        state.files.length > 0 &&
        state.phase === 'idle' &&
        !state.chainedSource
    );
    if (!currentTool || currentTool.inputKind !== 'image') {
      selectTool('image-convert');
    }
    loadFiles(imageFiles, { append: isAdding });

    const tool = getVisibleToolById(state.activeToolId);
    showToast({
      title: imageFiles.length > 1 ? `${imageFiles.length} images loaded` : 'Image loaded',
      message: tool ? `Ready in ${tool.title}.` : 'Ready to process.',
    });
    return;
  }

  showToast({
    title: 'Unsupported file type',
    message: 'Drop an image, audio, or video file.',
    type: 'warning',
  });
}

function openFilePicker({ append = false } = {}) {
  const tool = getVisibleToolById(state.activeToolId) || VISIBLE_TOOLS[0];
  const input = el('input', {
    type: 'file',
    accept: tool.accept,
    multiple: Boolean(tool.multiple),
    className: 'hidden',
  });
  input.addEventListener('change', () => {
    if (input.files && input.files.length > 0) {
      loadFiles(input.files, { append });
    }
    input.remove();
  });
  document.body.appendChild(input);
  input.click();
}

function subscribeToJobEvents(jobId) {
  closeEventSource();
  const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  state.eventSource = es;

  const handleUpdate = (event) => {
    try {
      const payload = JSON.parse(event.data);
      state.job = payload;
      state.phase = payload.status;
      renderMain();

      if (payload.status === 'completed') {
        closeEventSource();
        showToast({
          title: 'Processing complete',
          message: payload.result?.filename || 'Your file is ready to download.',
          type: 'success',
        });
      } else if (payload.status === 'failed') {
        closeEventSource();
        state.error = payload.error || 'Processing failed';
        renderMain();
        showToast({
          title: 'Processing failed',
          message: state.error,
          type: 'error',
        });
      } else if (payload.status === 'cancelled') {
        closeEventSource();
        showToast({ title: 'Job cancelled', message: 'Temporary files were removed.' });
        renderMain();
      }
    } catch {
      // Ignore malformed SSE payloads.
    }
  };

  es.addEventListener('status', handleUpdate);
  es.addEventListener('progress', handleUpdate);
  es.addEventListener('completed', handleUpdate);
  es.addEventListener('failed', handleUpdate);
  es.addEventListener('cancelled', handleUpdate);

  es.onerror = () => {
    if (state.phase === 'completed' || state.phase === 'failed' || state.phase === 'cancelled') {
      closeEventSource();
    }
  };
}

function appendToolOptions(target, tool, options) {
  if (tool.pole === 'audio') {
    appendAudioOptions(target, tool, options);
  } else if (tool.pole === 'video') {
    appendVideoOptions(target, tool, options);
  } else {
    appendImageOptions(target, tool, options);
  }
}

async function startJob() {
  const tool = getVisibleToolById(state.activeToolId);
  if (!tool) return;
  if (state.files.length === 0 && !state.chainedSource) {
    showToast({ title: 'No file selected', message: 'Choose a file first.', type: 'warning' });
    return;
  }

  const endpoint = `/api/jobs/${tool.pole}/${tool.action}`;
  state.error = null;
  state.uploadProgress = 0;

  try {
    if (state.chainedSource) {
      const payload = { sourceJobId: state.chainedSource.jobId };
      appendToolOptions(payload, tool, state.options);
      state.phase = 'queued';
      state.uploadProgress = 100;
      renderMain();

      const ac = new AbortController();
      state.uploadAbortController = ac;
      const res = await submitChainedJob({ url: endpoint, payload, signal: ac.signal });
      state.uploadAbortController = null;
      state.jobId = res.jobId;
      state.job = { ...res, progress: 0, stage: 'Queued' };
      subscribeToJobEvents(res.jobId);
      return;
    }

    const formData = new FormData();
    appendToolOptions(formData, tool, state.options);
    for (const f of state.files) {
      formData.append('files', f, f.name);
    }

    state.phase = 'uploading';
    renderMain();

    const ac = new AbortController();
    state.uploadAbortController = ac;

    const res = await uploadJobWithProgress({
      url: endpoint,
      formData,
      signal: ac.signal,
      onProgress: (pct) => {
        state.uploadProgress = pct;
        const bar = document.getElementById('mls-progress-bar');
        const label = document.getElementById('mls-progress-pct');
        if (bar) bar.style.width = `${pct}%`;
        if (label) label.textContent = `${pct}%`;
      },
    });

    state.uploadAbortController = null;
    state.jobId = res.jobId;
    state.phase = res.status || 'queued';
    state.job = { ...res, progress: 0, stage: 'Queued' };
    renderMain();
    subscribeToJobEvents(res.jobId);
  } catch (err) {
    state.uploadAbortController = null;
    if (err.name === 'AbortError') {
      state.phase = 'cancelled';
      state.error = null;
      showToast({ title: 'Upload cancelled' });
    } else {
      state.phase = 'failed';
      state.error = err.message || 'Unable to start job';
      showToast({ title: 'Error', message: state.error, type: 'error' });
    }
    renderMain();
  }
}

async function cancelActiveJob() {
  if (state.phase === 'uploading' && state.uploadAbortController) {
    state.uploadAbortController.abort();
    return;
  }
  if (state.jobId) {
    await cleanupServerJobIfUnused(state.jobId);
    closeEventSource();
    state.phase = 'cancelled';
    state.job = null;
    renderMain();
    showToast({ title: 'Cancelled', message: 'Processing stopped and temp files cleared.' });
  }
}

function triggerDownload() {
  if (!state.job?.result?.downloadUrl) return;
  const link = el('a', {
    href: state.job.result.downloadUrl,
    download: state.job.result.filename || 'download',
    className: 'hidden',
  });
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (state.job) {
    state.job.downloaded = true;
  }
  showToast({
    title: 'Download started',
    message: 'The temporary copy is deleted from the server as soon as transfer finishes.',
    type: 'success',
  });
  renderMain();
}

function renderTopNav() {
  if (navLinksEl) {
    clear(navLinksEl);
    let lastPole = null;
    for (const tool of VISIBLE_TOOLS) {
      if (lastPole && tool.pole !== lastPole) {
        navLinksEl.appendChild(
          el('span', { className: 'mx-1 h-4 w-px shrink-0 bg-neutral-200 dark:bg-carbon-700', 'aria-hidden': 'true' })
        );
      }
      lastPole = tool.pole;
      const active = tool.id === state.activeToolId;
      navLinksEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            title: tool.title,
            'aria-current': active ? 'page' : null,
            className: `whitespace-nowrap rounded-lg px-1.5 py-1.5 text-[12.5px] transition-colors xl:px-2.5 xl:text-sm ${
              active
                ? tool.theme.navActiveClass
                : 'font-medium text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-carbon-800'
            }`,
            onClick: () => selectTool(tool.id),
          },
          tool.shortTitle
        )
      );
    }
  }

  if (mobileNavEl) {
    clear(mobileNavEl);
    const homeActive = state.activeToolId === null;
    mobileNavEl.appendChild(
      el(
        'button',
        {
          type: 'button',
          'aria-current': homeActive ? 'page' : null,
          className: `whitespace-nowrap rounded-full px-3 py-1.5 text-xs transition-colors ${
            homeActive
              ? 'bg-violet-50 font-semibold text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'
              : 'bg-neutral-100/70 font-medium text-neutral-600 dark:bg-carbon-800/70 dark:text-neutral-300'
          }`,
          onClick: goHome,
        },
        'Home'
      )
    );
    for (const tool of VISIBLE_TOOLS) {
      const active = tool.id === state.activeToolId;
      mobileNavEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            title: tool.title,
            'aria-current': active ? 'page' : null,
            className: `whitespace-nowrap rounded-full px-3 py-1.5 text-xs transition-colors ${
              active
                ? tool.theme.mobileNavActiveClass
                : 'bg-neutral-100/70 font-medium text-neutral-600 dark:bg-carbon-800/70 dark:text-neutral-300'
            }`,
            onClick: () => selectTool(tool.id),
          },
          tool.shortTitle
        )
      );
    }
  }
}

function renderHomeView() {
  const container = el('div', { className: 'mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-10 lg:py-8' });

  const filters = [
    { id: 'all', label: 'All tools' },
    ...TOOL_GROUPS.filter((g) => VISIBLE_TOOLS.some((t) => t.pole === g.id)).map((g) => ({
      id: g.id,
      label: g.label,
    })),
  ];

  const filterBar = el(
    'div',
    { className: 'mb-6 flex flex-wrap items-center justify-center gap-2' },
    filters.map((f) => {
      const active = state.homeFilter === f.id;
      return el(
        'button',
        {
          type: 'button',
          className: `rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors ${
            active
              ? 'border-violet-600 bg-violet-600 text-white dark:border-violet-500 dark:bg-violet-600 dark:text-white'
              : 'border-neutral-200 bg-white text-neutral-600 hover:border-violet-400 hover:text-violet-600 dark:border-carbon-700 dark:bg-carbon-900 dark:text-neutral-400 dark:hover:border-violet-500 dark:hover:text-violet-400'
          }`,
          onClick: () => {
            state.homeFilter = f.id;
            renderMain();
          },
        },
        f.label
      );
    })
  );

  const displayedTools =
    state.homeFilter === 'all'
      ? VISIBLE_TOOLS
      : VISIBLE_TOOLS.filter((t) => t.pole === state.homeFilter);

  const grid = el(
    'div',
    { className: 'grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3' },
    displayedTools.map((tool) =>
      el(
        'button',
        {
          type: 'button',
          className: `group flex flex-col items-start rounded-xl border border-neutral-200 bg-white p-5 text-left shadow-sm transition-all hover:shadow-md dark:border-carbon-800 dark:bg-carbon-900 sm:p-6 ${tool.theme.cardHoverClass}`,
          onClick: () => selectTool(tool.id),
        },
        el(
          'div',
          {
            className: `mb-4 flex h-12 w-12 items-center justify-center rounded-lg transition-colors sm:h-14 sm:w-14 ${tool.badgeClass} ${tool.theme.iconHoverClass}`,
          },
          icon(tool.icon, 'h-7 w-7 sm:h-8 sm:w-8')
        ),
        el(
          'h2',
          {
            className: `text-lg font-bold text-neutral-900 transition-colors dark:text-neutral-100 sm:text-xl ${tool.theme.titleHoverClass}`,
          },
          tool.title
        ),
        el(
          'p',
          { className: 'mt-1.5 text-sm text-neutral-500 dark:text-neutral-400' },
          tool.description
        )
      )
    )
  );

  const hint = el(
    'p',
    { className: 'mt-10 text-center text-xs text-neutral-400 dark:text-neutral-500' },
    'Drop image, audio, or video files anywhere on this page to get started.'
  );

  container.append(filterBar, grid, hint);
  return container;
}

function renderControls(tool) {
  if (!controlsSlot) return;
  clear(controlsSlot);
  if (previewSlot) {
    clear(previewSlot);
  }
  const controlState = {
    options: state.options,
    files: state.files,
    filePreviews: state.filePreviews,
    chainedSource: state.chainedSource,
    exifReport: state.exifReport,
    mediaMeta: state.mediaMeta,
    previewSlot,
    probe: null,
    rerenderControls: () => renderControls(tool),
    rerenderView: () => renderMain(),
    getMediaElement: () =>
      activeTrimEditor?.getAudioElement?.() ||
      activeTrimEditor?.getVideoElement?.() ||
      state.mediaElement,
    getExistingTrimEditor: () => activeTrimEditor,
    setTrimEditor: (editor) => {
      activeTrimEditor = editor;
      state.mediaElement =
        editor?.getAudioElement?.() || editor?.getVideoElement?.() || null;
    },
    setMediaMeta: (meta) => {
      state.mediaMeta = meta;
    },
    getTrimInputRefs: () => activeTrimInputRefs,
    setTrimInputRefs: (refs) => {
      activeTrimInputRefs = refs;
    },
  };
  if (tool.pole === 'audio') {
    controlsSlot.appendChild(createAudioControls(tool, controlState));
  } else if (tool.pole === 'video') {
    controlsSlot.appendChild(createVideoControls(tool, controlState));
  } else {
    controlsSlot.appendChild(createImageControls(tool, controlState));
  }
}

function renderFilesSection(tool) {
  if (state.chainedSource) {
    const chainBar = el(
      'div',
      { className: 'mls-panel-subtle flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between' },
      el(
        'div',
        { className: 'flex min-w-0 items-center gap-3' },
        el(
          'div',
          { className: 'rounded-xl border border-neutral-200 bg-white p-2.5 dark:border-carbon-700 dark:bg-carbon-800' },
          icon('Send', `h-5 w-5 ${tool.theme.accentTextClass}`)
        ),
        el(
          'div',
          { className: 'min-w-0' },
          el('div', { className: 'truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100' }, state.chainedSource.filename),
          el(
            'div',
            { className: 'mt-0.5 flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400' },
            el('span', {}, 'Chained from previous step (no re-upload)'),
            el('span', { className: 'font-mono' }, formatBytes(state.chainedSource.size))
          )
        )
      ),
      el(
        'div',
        { className: 'flex shrink-0 flex-wrap gap-2' },
        el('button', { type: 'button', className: 'mls-btn-secondary', onClick: () => openFilePicker() }, 'Change file'),
        el(
          'button',
          {
            type: 'button',
            className: 'mls-btn-ghost',
            onClick: () => {
              resetFiles({ deleteRemote: false });
              renderMain();
            },
          },
          'New file'
        )
      )
    );

    const hasVideoInlinePlayer =
      state.chainedSource.kind === 'video' &&
      !(tool.pole === 'video' && (tool.action === 'trim' || tool.action === 'gif'));

    if (hasVideoInlinePlayer) {
      const videoEl = el('video', {
        src: `/api/jobs/${encodeURIComponent(state.chainedSource.jobId)}/preview`,
        controls: true,
        preload: 'metadata',
        className: 'block max-h-[380px] w-full rounded-lg bg-black',
      });
      state.mediaElement = videoEl;
      videoEl.addEventListener('loadedmetadata', () => {
        state.mediaMeta = {
          duration: Number.isFinite(videoEl.duration) ? videoEl.duration : 0,
          width: videoEl.videoWidth || null,
          height: videoEl.videoHeight || null,
        };
        if (controlsSlot) renderControls(tool);
      }, { once: true });

      return el(
        'div',
        { className: 'space-y-3' },
        chainBar,
        el('div', { className: 'overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 p-2 dark:border-carbon-700 dark:bg-carbon-950' }, videoEl)
      );
    }

    return chainBar;
  }

  const totalSize = state.files.reduce((sum, f) => sum + (f.size || 0), 0);
  const count = state.files.length;

  const summaryHeader = el(
    'div',
    { className: 'flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between' },
    el(
      'div',
      { className: 'min-w-0' },
      el(
        'div',
        { className: 'text-sm font-semibold text-neutral-900 dark:text-neutral-100' },
        count === 1 ? state.files[0].name : `${count} images selected`
      ),
      el(
        'div',
        { className: 'mt-0.5 flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400' },
        el('span', { className: 'font-mono' }, formatBytes(totalSize)),
        state.mediaMeta?.width && state.mediaMeta?.height
          ? el('span', { className: 'font-mono' }, `${state.mediaMeta.width}x${state.mediaMeta.height}`)
          : null,
        state.mediaMeta?.duration
          ? el('span', { className: 'font-mono' }, formatDuration(state.mediaMeta.duration))
          : null,
        count > 1 ? el('span', {}, 'Exported together as a ZIP archive') : null
      )
    ),
    el(
      'div',
      { className: 'flex shrink-0 flex-wrap gap-2' },
      tool.multiple
        ? el(
            'button',
            {
              type: 'button',
              className: 'mls-btn-secondary',
              onClick: () => openFilePicker({ append: true }),
            },
            icon('Plus', 'h-4 w-4'),
            'Add more'
          )
        : null,
      el(
        'button',
        {
          type: 'button',
          className: 'mls-btn-secondary',
          onClick: () => openFilePicker({ append: false }),
        },
        'Change file'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'mls-btn-ghost',
          onClick: () => {
            resetFiles({ deleteRemote: true });
            renderMain();
          },
        },
        'New file'
      )
    )
  );

  const thumbGrid = el(
    'div',
    { className: 'grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4' },
    state.files.map((file, idx) => {
      const previewUrl = state.filePreviews[idx];
      return el(
        'div',
        {
          className:
            'group relative overflow-hidden rounded-xl border border-neutral-200 bg-neutral-50 dark:border-carbon-700 dark:bg-carbon-850',
        },
        el(
          'button',
          {
            type: 'button',
            className:
              'absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900/75 text-white opacity-90 transition-opacity hover:bg-neutral-900 sm:opacity-0 sm:group-hover:opacity-100',
            'aria-label': `Remove ${file.name}`,
            onClick: () => removeFileAt(idx),
          },
          icon('X', 'h-3.5 w-3.5')
        ),
        previewUrl
          ? el('img', {
              src: previewUrl,
              alt: file.name,
              className: 'h-24 w-full bg-neutral-100 object-cover dark:bg-carbon-950',
            })
          : el(
              'div',
              { className: 'flex h-24 w-full items-center justify-center bg-neutral-100 dark:bg-carbon-950' },
              icon('Image', 'h-6 w-6 text-neutral-400')
            ),
        el(
          'div',
          { className: 'p-2' },
          el('div', { className: 'truncate text-xs font-medium text-neutral-800 dark:text-neutral-200' }, file.name),
          el('div', { className: 'font-mono text-[11px] text-neutral-500 dark:text-neutral-400' }, formatBytes(file.size))
        )
      );
    })
  );

  const activeTool = getVisibleToolById(state.activeToolId);
  const hideSingleThumb =
    (activeTool?.action === 'resize' ||
      activeTool?.action === 'crop' ||
      (activeTool?.pole === 'audio' && activeTool?.action === 'trim') ||
      (activeTool?.pole === 'video' && (activeTool?.action === 'trim' || activeTool?.action === 'gif'))) &&
    count === 1;

  if (hideSingleThumb) {
    return el('div', { className: 'space-y-3' }, summaryHeader);
  }

  if (count === 1 && state.filePreviews[0]) {
    if (tool.inputKind === 'audio') {
      const audioEl = el('audio', {
        src: state.filePreviews[0],
        controls: true,
        preload: 'metadata',
        className: 'w-full',
      });
      state.mediaElement = audioEl;
      audioEl.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
          state.mediaMeta = { duration: audioEl.duration, width: null, height: null };
          if (controlsSlot) renderControls(tool);
        }
      }, { once: true });

      const audioCard = el(
        'div',
        {
          className:
            'flex flex-col gap-5 rounded-xl border border-neutral-200 bg-neutral-50 p-6 dark:border-carbon-700 dark:bg-carbon-950',
        },
        el(
          'div',
          { className: 'flex items-center gap-4' },
          el(
            'div',
            { className: `flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${tool.badgeClass}` },
            icon(tool.icon, 'h-6 w-6')
          ),
          el(
            'div',
            { className: 'min-w-0' },
            el('div', { className: 'truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100' }, state.files[0].name),
            el(
              'div',
              { className: 'mt-0.5 font-mono text-xs text-neutral-500 dark:text-neutral-400' },
              formatBytes(state.files[0].size)
            )
          )
        ),
        audioEl
      );
      return el('div', { className: 'space-y-3' }, summaryHeader, audioCard);
    }

    if (tool.inputKind === 'video') {
      const videoEl = el('video', {
        src: state.filePreviews[0],
        controls: true,
        preload: 'metadata',
        className: 'block max-h-[380px] w-full rounded-lg bg-black',
      });
      state.mediaElement = videoEl;
      videoEl.addEventListener('loadedmetadata', () => {
        state.mediaMeta = {
          duration: Number.isFinite(videoEl.duration) ? videoEl.duration : 0,
          width: videoEl.videoWidth || null,
          height: videoEl.videoHeight || null,
        };
        if (controlsSlot) renderControls(tool);
      }, { once: true });

      const videoCard = el(
        'div',
        {
          className:
            'overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 p-2 dark:border-carbon-700 dark:bg-carbon-950',
        },
        videoEl
      );
      return el('div', { className: 'space-y-3' }, summaryHeader, videoCard);
    }

    const singlePreviewFrame = el(
      'div',
      {
        className:
          'flex w-full items-center justify-center overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 p-3 dark:border-carbon-700 dark:bg-carbon-950',
      },
      el('img', {
        src: state.filePreviews[0],
        alt: state.files[0].name,
        className: 'block max-h-[380px] max-w-full rounded-lg object-contain',
      })
    );
    return el('div', { className: 'space-y-3' }, summaryHeader, singlePreviewFrame);
  }

  return el('div', { className: 'space-y-3' }, summaryHeader, thumbGrid);
}

function renderProgressPanel(tool) {
  const isUploading = state.phase === 'uploading';
  const pct = isUploading ? state.uploadProgress : Number(state.job?.progress || 0);
  const stageLabel = isUploading
    ? tool.multiple && state.files.length > 1
      ? 'Uploading images to local server...'
      : 'Uploading file to local server...'
    : state.phase === 'queued'
      ? `Queued${state.job?.queuePosition ? ` (position ${state.job.queuePosition})` : ''}`
      : state.job?.stage || 'Processing...';

  return el(
    'div',
    { className: 'mls-card p-6 sm:p-8' },
    el(
      'div',
      { className: 'flex items-center justify-between gap-4' },
      el(
        'div',
        { className: 'flex items-center gap-3' },
        icon('Loader2', `h-5 w-5 animate-spin ${tool.theme.accentTextClass}`),
        el(
          'div',
          { className: 'text-sm font-semibold text-neutral-900 dark:text-neutral-100' },
          stageLabel
        )
      ),
      el('span', { id: 'mls-progress-pct', className: `font-mono text-sm font-semibold ${tool.theme.accentTextClass}` }, `${pct}%`)
    ),
    el(
      'div',
      { className: 'mt-4 h-2.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-carbon-800' },
      el('div', {
        id: 'mls-progress-bar',
        className: `h-full rounded-full transition-all duration-200 ${tool.theme.progressBarClass}`,
        style: { width: `${Math.max(2, Math.min(100, pct))}%` },
      })
    ),
    el(
      'div',
      { className: 'mt-5 flex justify-end' },
      el(
        'button',
        { type: 'button', className: 'mls-btn-danger', onClick: cancelActiveJob },
        icon('Square', 'h-3.5 w-3.5'),
        'Cancel'
      )
    )
  );
}

function renderResultPanel(tool) {
  const result = state.job?.result;
  if (!result) return null;
  const downloaded = Boolean(state.job?.downloaded);
  const nextTools = !downloaded ? getVisibleToolsForOutputKind(result.kind, tool.id) : [];

  const originalSize =
    state.chainedSource?.size || state.files.reduce((sum, f) => sum + (f.size || 0), 0);
  const sizeDiff =
    originalSize > 0 && result.size > 0
      ? Math.round(((result.size - originalSize) / originalSize) * 100)
      : null;

  return el(
    'div',
    { className: 'mls-card space-y-5 p-6 sm:p-8' },
    el(
      'div',
      { className: 'flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between' },
      el(
        'div',
        { className: 'flex min-w-0 items-start gap-3' },
        icon('CheckCircle2', 'mt-0.5 h-6 w-6 shrink-0 text-emerald-600 dark:text-emerald-400'),
        el(
          'div',
          { className: 'min-w-0' },
          el('h3', { className: 'truncate text-base font-bold text-neutral-900 dark:text-neutral-100' }, result.filename),
          el(
            'div',
            { className: 'mt-1 flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400' },
            el('span', { className: 'font-mono' }, formatBytes(result.size)),
            sizeDiff !== null && !Number.isNaN(sizeDiff)
              ? el(
                  'span',
                  {
                    className: `rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                      sizeDiff <= 0
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-neutral-200 text-neutral-700 dark:bg-carbon-800 dark:text-neutral-300'
                    }`,
                  },
                  `${sizeDiff > 0 ? '+' : ''}${sizeDiff}%`
                )
              : null
          )
        )
      ),
      el(
        'div',
        { className: 'flex shrink-0 flex-wrap gap-2' },
        downloaded
          ? el(
              'span',
              { className: 'inline-flex items-center gap-1.5 rounded-xl bg-neutral-100 px-3.5 py-2 text-xs font-medium text-neutral-600 dark:bg-carbon-800 dark:text-neutral-300' },
              icon('Check', 'h-3.5 w-3.5'),
              'Downloaded & cleared'
            )
          : el(
              'button',
              { type: 'button', className: tool.theme.btnPrimaryClass, onClick: triggerDownload },
              icon('Download', 'h-4 w-4'),
              'Download'
            ),
        el(
          'button',
          {
            type: 'button',
            className: 'mls-btn-secondary',
            onClick: () => {
              resetFiles({ deleteRemote: true });
              renderMain();
            },
          },
          icon('RefreshCw', 'h-4 w-4'),
          'New file'
        )
      )
    ),
    nextTools.length > 0
      ? el(
          'div',
          { className: 'border-t border-neutral-200 pt-4 dark:border-carbon-700' },
          el('div', { className: 'mls-label' }, 'Send to another tool (no re-upload)'),
          el(
            'div',
            { className: 'flex flex-wrap gap-2' },
            nextTools.map((target) =>
              el(
                'button',
                {
                  type: 'button',
                  className: `mls-chip gap-1.5 text-xs ${target.theme.chipHoverClass}`,
                  onClick: () => {
                    selectTool(target.id, {
                      preserveChained: {
                        jobId: state.jobId,
                        filename: result.filename,
                        size: result.size,
                        kind: result.kind,
                      },
                    });
                  },
                },
                icon(target.icon, 'h-3.5 w-3.5'),
                target.title
              )
            )
          ),
          el(
            'p',
            { className: 'mt-2 text-[11px] text-neutral-500 dark:text-neutral-400' },
            'Chain first if you want another operation. Clicking Download deletes the temporary file from the server right after transfer.'
          )
        )
      : null
  );
}

function renderToolView(tool) {
  const hasInput = state.files.length > 0 || Boolean(state.chainedSource);
  const isBusy = state.phase === 'uploading' || state.phase === 'queued' || state.phase === 'running';
  const isCompleted = state.phase === 'completed';
  const isEditing = hasInput && !isBusy && !isCompleted;

  const container = el('div', {
    className: isEditing
      ? 'mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 sm:py-6'
      : 'mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-10',
  });

  if (isEditing) {
    const compactHeader = el(
      'div',
      { className: 'mb-4 flex flex-wrap items-center justify-between gap-3' },
      el(
        'div',
        { className: 'flex items-center gap-3' },
        el(
          'div',
          { className: `flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tool.badgeClass}` },
          icon(tool.icon, 'h-5 w-5')
        ),
        el(
          'div',
          {},
          el('h1', { className: 'text-xl font-bold leading-tight tracking-tight text-neutral-900 dark:text-neutral-100' }, tool.title),
          el('p', { className: 'text-xs text-neutral-500 dark:text-neutral-400' }, tool.description)
        )
      ),
      el(
        'button',
        {
          type: 'button',
          className: `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-500 transition-colors hover:bg-neutral-200/60 dark:text-neutral-400 dark:hover:bg-carbon-800 ${tool.theme.titleHoverClass}`,
          onClick: goHome,
        },
        icon('ArrowLeft', 'h-4 w-4'),
        'All tools'
      )
    );

    previewSlot = el('div', { className: 'empty:hidden' });
    controlsSlot = el('div', {});

    const leftCol = el(
      'div',
      { className: 'space-y-4 lg:sticky lg:top-20 lg:col-span-7' },
      renderFilesSection(tool),
      previewSlot
    );

    const rightChildren = [];

    if (state.phase === 'failed' && state.error) {
      rightChildren.push(
        el(
          'div',
          {
            className:
              'flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 p-3.5 text-sm text-red-800 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300',
          },
          icon('AlertCircle', 'mt-0.5 h-4 w-4 shrink-0'),
          el('div', { className: 'min-w-0 flex-1' }, state.error)
        )
      );
    }

    if (state.phase === 'cancelled') {
      rightChildren.push(
        el(
          'div',
          {
            className:
              'flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-100 p-3 text-xs text-neutral-700 dark:border-carbon-700 dark:bg-carbon-850 dark:text-neutral-300',
          },
          icon('Info', 'h-4 w-4 shrink-0'),
          'Previous run was cancelled. Your selection is ready to run again or change.'
        )
      );
    }

    rightChildren.push(
      controlsSlot,
      el(
        'div',
        { className: 'border-t border-neutral-200 pt-4 dark:border-carbon-700' },
        el(
          'button',
          {
            type: 'button',
            className: `${tool.theme.btnPrimaryClass} w-full py-2.5 font-semibold`,
            disabled: !hasInput,
            onClick: startJob,
          },
          icon('Play', 'h-4 w-4'),
          tool.title
        )
      )
    );

    const rightCol = el(
      'div',
      {
        className:
          'space-y-4 border-t border-neutral-200 pt-4 dark:border-carbon-700 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0',
      },
      rightChildren
    );

    const card = el(
      'div',
      { className: 'mls-card grid grid-cols-1 gap-6 p-4 sm:p-6 lg:grid-cols-12 lg:items-start' },
      leftCol,
      rightCol
    );

    container.append(compactHeader, card);
    renderControls(tool);
    return container;
  }

  previewSlot = null;

  const backBtn = el(
    'button',
    {
      type: 'button',
      className: `mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-neutral-500 transition-colors dark:text-neutral-400 ${tool.theme.titleHoverClass}`,
      onClick: goHome,
    },
    icon('ArrowLeft', 'h-4 w-4'),
    'All tools'
  );

  const header = el(
    'div',
    { className: 'mb-6 flex items-start gap-4' },
    el(
      'div',
      { className: `flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${tool.badgeClass}` },
      icon(tool.icon, 'h-6 w-6')
    ),
    el(
      'div',
      {},
      el('h1', { className: 'text-2xl font-bold tracking-tight text-neutral-900 dark:text-neutral-100' }, tool.title),
      el('p', { className: 'mt-1 text-sm text-neutral-500 dark:text-neutral-400' }, tool.description)
    )
  );

  container.append(backBtn, header);

  if (isBusy) {
    destroyTrimEditor();
    container.appendChild(renderProgressPanel(tool));
    return container;
  }

  if (isCompleted) {
    destroyTrimEditor();
    const resultPanel = renderResultPanel(tool);
    if (resultPanel) container.appendChild(resultPanel);
    return container;
  }

  const card = el('div', { className: 'mls-card p-5 sm:p-7' });

  const dropTitle =
    tool.inputKind === 'video'
      ? 'Click or drop a video file here'
      : tool.inputKind === 'audio'
        ? 'Click or drop an audio file here'
        : 'Click or drop images here';
  const dropSubtitle =
    tool.inputKind === 'video'
      ? `MP4, WebM, MOV, MKV, AVI - up to ${state.health?.maxFileSizeMb || 1024} MB per file.`
      : tool.inputKind === 'audio'
        ? `MP3, WAV, FLAC, OGG, M4A, OPUS - up to ${state.health?.maxFileSizeMb || 1024} MB per file.`
        : `JPG, PNG, WebP, AVIF, HEIC - up to ${state.health?.maxFileSizeMb || 1024} MB per file.`;

  card.appendChild(
    el(
      'button',
      {
        type: 'button',
        className: `group flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-neutral-300 bg-neutral-50/70 px-6 py-16 text-center transition-colors dark:border-carbon-600 dark:bg-carbon-850 ${tool.theme.dropzoneHoverClass}`,
        onClick: () => openFilePicker({ append: false }),
      },
      el(
        'div',
        {
          className: `mb-3 rounded-xl border p-3.5 shadow-sm transition-colors ${tool.theme.dropIconClass}`,
        },
        icon('Upload', 'h-6 w-6')
      ),
      el('div', { className: 'text-sm font-semibold text-neutral-900 dark:text-neutral-100' }, dropTitle),
      el('div', { className: 'mt-1 text-xs text-neutral-500 dark:text-neutral-400' }, dropSubtitle)
    )
  );

  controlsSlot = null;
  container.appendChild(card);
  return container;
}

function renderMain() {
  if (!mainEl) return;
  clear(mainEl);
  const tool = getVisibleToolById(state.activeToolId);
  if (!tool) {
    mainEl.appendChild(renderHomeView());
  } else {
    mainEl.appendChild(renderToolView(tool));
  }
}

function renderAll() {
  renderTopNav();
  renderMain();
}

function buildShell() {
  clear(root);

  navLinksEl = el('nav', {
    className: 'hidden min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar lg:flex',
    'aria-label': 'Primary navigation',
  });

  mobileNavEl = el('nav', {
    className:
      'flex items-center gap-1.5 overflow-x-auto no-scrollbar border-t border-neutral-100 px-4 py-2 dark:border-carbon-800 lg:hidden',
    'aria-label': 'Mobile navigation',
  });

  themeBtnIconSlot = el('span', { className: 'flex items-center justify-center' });

  const commandPalette = createCommandPalette({
    getCommands: () => [
      {
        group: 'Navigation',
        title: 'All tools (Home)',
        description: 'Return to the main tool grid.',
        icon: 'LayoutGrid',
        keywords: 'home grid all tools overview',
        run: goHome,
      },
      ...VISIBLE_TOOLS.map((t) => ({
        group: TOOL_GROUPS.find((g) => g.id === t.pole)?.label || 'Tools',
        title: t.title,
        description: t.description,
        icon: t.icon,
        keywords: t.keywords,
        run: () => selectTool(t.id),
      })),
      {
        group: 'Actions',
        title: 'Toggle light / dark theme',
        description: 'Switch between light and Carbon dark mode.',
        icon: isDarkMode() ? 'Sun' : 'Moon',
        keywords: 'theme dark light carbon neutral',
        run: toggleTheme,
      },
      {
        group: 'Actions',
        title: 'New file',
        description: 'Clear active selection and start fresh.',
        icon: 'Trash2',
        keywords: 'clear reset new file',
        run: () => {
          resetFiles({ deleteRemote: true });
          renderMain();
        },
      },
    ],
  });

  const header = el(
    'header',
    {
      className:
        'sticky top-0 z-40 border-b border-neutral-200 bg-white/95 shadow-sm backdrop-blur dark:border-carbon-800 dark:bg-carbon-900/95',
    },
    el(
      'div',
      { className: 'mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-4 sm:h-16 sm:px-6 lg:gap-4 lg:px-8' },
      el(
        'button',
        {
          type: 'button',
          className:
            'flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-lg font-bold text-violet-600 transition-opacity hover:opacity-85 dark:text-violet-400 sm:text-xl',
          onClick: goHome,
        },
        el('img', {
          src: '/icons/icon.svg',
          alt: '',
          className: 'h-7 w-7 shrink-0 rounded-lg',
          'aria-hidden': 'true',
        }),
        el('span', {}, 'Media Local Suite')
      ),
      navLinksEl,
      el(
        'div',
        { className: 'flex shrink-0 items-center gap-1.5 sm:gap-2' },
        el(
          'button',
          {
            type: 'button',
            className:
              'inline-flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-100/80 px-2.5 py-1.5 text-sm text-neutral-500 transition-colors hover:border-neutral-300 hover:text-neutral-800 dark:border-carbon-700 dark:bg-carbon-800/80 dark:text-neutral-400 dark:hover:border-carbon-600 dark:hover:text-neutral-100 sm:px-3',
            'aria-label': 'Open command palette',
            title: 'Quick search (Ctrl+K)',
            onClick: () => commandPalette.open(),
          },
          icon('Search', 'h-4 w-4'),
          el('span', { className: 'hidden text-xs font-medium xl:inline' }, 'Search'),
          el(
            'kbd',
            {
              className:
                'hidden items-center rounded border border-neutral-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-neutral-500 dark:border-carbon-700 dark:bg-carbon-900 dark:text-neutral-400 sm:inline-flex',
            },
            'Ctrl K'
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className:
              'shrink-0 rounded-lg p-2 text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-carbon-800',
            'aria-label': 'Toggle dark mode',
            title: 'Toggle dark mode',
            onClick: toggleTheme,
          },
          themeBtnIconSlot
        )
      )
    ),
    mobileNavEl
  );

  mainEl = el('main', { className: 'flex-1' });

  const shell = el('div', { className: 'flex min-h-screen flex-col' }, header, mainEl);
  root.appendChild(shell);
  updateThemeButtonIcon();
}

async function fetchHealth() {
  try {
    const res = await fetch('/api/health');
    if (res.ok || res.status === 503) {
      state.health = await res.json();
      if (state.activeToolId && state.phase === 'idle' && state.files.length === 0 && !state.chainedSource) {
        renderMain();
      }
    }
  } catch {
    state.health = null;
  }
}

function init() {
  const initialHash = window.location.hash.replace('#', '');
  if (initialHash && initialHash !== 'home' && getVisibleToolById(initialHash)) {
    state.activeToolId = initialHash;
  } else {
    state.activeToolId = null;
  }

  buildShell();
  renderAll();
  attachGlobalSmartDrop({ onFilesDropped: handleSmartDrop });
  fetchHealth();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
}

init();
