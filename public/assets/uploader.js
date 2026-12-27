import { el, icon } from './dom.js';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'heif', 'gif', 'bmp', 'tif', 'tiff']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'oga', 'm4a', 'aac', 'opus', 'wma']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'ogv', 'ts', 'flv', '3gp']);

export function classifyFile(file) {
  const mime = String(file?.type || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';

  const name = String(file?.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot !== -1 ? name.slice(dot + 1) : '';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return 'unknown';
}

export function attachGlobalSmartDrop({ onFilesDropped }) {
  let dragDepth = 0;

  const overlay = el(
    'div',
    {
      className:
        'pointer-events-none fixed inset-0 z-40 hidden items-center justify-center bg-neutral-900/40 p-6 backdrop-blur-sm dark:bg-black/60',
    },
    el(
      'div',
      {
        className:
          'flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-violet-500 bg-white/95 p-10 text-center text-neutral-900 shadow-2xl dark:bg-carbon-900/95 dark:text-neutral-100',
      },
      el(
        'div',
        { className: 'rounded-full border border-violet-200 bg-violet-50 p-4 text-violet-600 dark:border-violet-900/60 dark:bg-violet-950/60 dark:text-violet-400' },
        icon('FolderInput', 'h-8 w-8')
      ),
      el('h2', { className: 'text-lg font-semibold' }, 'Drop media files to get started'),
      el(
        'p',
        { className: 'text-sm text-neutral-500 dark:text-neutral-400' },
        'Images, audio, and video are opened directly in the matching tool.'
      )
    )
  );

  document.body.appendChild(overlay);

  const show = () => {
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
  };

  const hide = () => {
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
  };

  const hasFiles = (e) => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  };

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    show();
  });

  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
  });

  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      hide();
    }
  });

  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    hide();
    const dropped = Array.from(e.dataTransfer?.files || []);
    if (dropped.length > 0) {
      onFilesDropped(dropped);
    }
  });
}

export function uploadJobWithProgress({ url, formData, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.responseType = 'json';

    const onAbort = () => {
      xhr.abort();
    };

    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable && typeof onProgress === 'function') {
        const pct = Math.round((event.loaded / event.total) * 100);
        onProgress(pct, event.loaded, event.total);
      }
    });

    xhr.addEventListener('load', () => {
      cleanup();
      const body =
        xhr.response && typeof xhr.response === 'object'
          ? xhr.response
          : (() => {
              try {
                return JSON.parse(xhr.responseText || '{}');
              } catch {
                return {};
              }
            })();

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body);
      } else {
        reject(new Error(body.error || `Upload failed with status ${xhr.status}`));
      }
    });

    xhr.addEventListener('error', () => {
      cleanup();
      reject(new Error('Network error during upload'));
    });

    xhr.addEventListener('abort', () => {
      cleanup();
      reject(new DOMException('Upload cancelled', 'AbortError'));
    });

    xhr.send(formData);
  });
}

export async function submitChainedJob({ url, payload, signal }) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `Request failed with status ${res.status}`);
  }
  return body;
}
