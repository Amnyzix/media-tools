import { LUCIDE_ICONS } from './lucide-icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);

  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) {
        continue;
      }
      if (key === 'className') {
        node.className = value;
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== undefined && dv !== null) {
            node.dataset[dk] = String(dv);
          }
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [sk, sv] of Object.entries(value)) {
          node.style[sk] = sv;
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }

  return node;
}

export function clear(node) {
  if (node) {
    node.replaceChildren();
  }
}

export function icon(name, className = 'h-4 w-4') {
  const spec = LUCIDE_ICONS[name];
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);

  const shapes =
    Array.isArray(spec) && spec[0] === 'svg' && Array.isArray(spec[2])
      ? spec[2]
      : Array.isArray(spec)
        ? spec
        : [];

  for (const entry of shapes) {
    if (!Array.isArray(entry)) continue;
    const [tag, attrs] = entry;
    const shape = document.createElementNS(SVG_NS, tag);
    if (attrs && typeof attrs === 'object') {
      for (const [k, v] of Object.entries(attrs)) {
        shape.setAttribute(k, String(v));
      }
    }
    svg.appendChild(shape);
  }

  return svg;
}

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(num) / Math.log(1024)));
  const value = num / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sStr = s.toFixed(1).padStart(4, '0');
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sStr}`;
  }
  return `${String(m).padStart(2, '0')}:${sStr}`;
}

export function formatTimeInput(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sStr = s.toFixed(2).replace(/\.?0+$/, '');
  const sParts = sStr.split('.');
  const secPadded = sParts[0].padStart(2, '0') + (sParts[1] ? `.${sParts[1]}` : '');
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${secPadded}`;
  }
  return `${String(m).padStart(2, '0')}:${secPadded}`;
}

let toastContainer = null;

function ensureToastContainer() {
  if (!toastContainer || !document.body.contains(toastContainer)) {
    toastContainer = el('div', {
      className:
        'pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0',
      'aria-live': 'polite',
    });
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

export function showToast({ title, message = '', type = 'info', duration = 4000 }) {
  const container = ensureToastContainer();
  const iconName =
    type === 'error'
      ? 'AlertCircle'
      : type === 'success'
        ? 'CheckCircle2'
        : type === 'warning'
          ? 'AlertTriangle'
          : 'Info';

  const borderClass =
    type === 'error'
      ? 'border-red-300 dark:border-red-900'
      : type === 'success'
        ? 'border-emerald-300 dark:border-emerald-900'
        : 'border-neutral-300 dark:border-carbon-700';

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'rounded p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-carbon-800 dark:hover:text-neutral-100',
      'aria-label': 'Dismiss notification',
    },
    icon('X', 'h-3.5 w-3.5')
  );

  const toast = el(
    'div',
    {
      className: `pointer-events-auto flex items-start gap-3 rounded-xl border bg-white p-3.5 shadow-lg dark:bg-carbon-900 ${borderClass}`,
    },
    icon(iconName, 'mt-0.5 h-4 w-4 shrink-0 text-neutral-700 dark:text-neutral-200'),
    el(
      'div',
      { className: 'min-w-0 flex-1' },
      el('p', { className: 'text-sm font-medium text-neutral-900 dark:text-neutral-100' }, title),
      message
        ? el('p', { className: 'mt-0.5 text-xs text-neutral-600 dark:text-neutral-400' }, message)
        : null
    ),
    closeBtn
  );

  const remove = () => {
    toast.remove();
  };
  closeBtn.addEventListener('click', remove);
  container.appendChild(toast);

  if (duration > 0) {
    setTimeout(remove, duration);
  }
}
