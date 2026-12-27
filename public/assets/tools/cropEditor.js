import { el } from '../dom.js';

const PRESET_RATIOS = {
  '1:1': 1,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '9:16': 9 / 16,
};

export function resolveRatioValue(aspectRatio, naturalSize) {
  if (!aspectRatio || aspectRatio === 'free') return null;
  if (aspectRatio === 'original') {
    if (naturalSize && naturalSize.width > 0 && naturalSize.height > 0) {
      return naturalSize.width / naturalSize.height;
    }
    return null;
  }
  return PRESET_RATIOS[aspectRatio] || null;
}

export function computeCenteredRect(natW, natH, ratioVal) {
  if (!ratioVal) {
    return { x: 0, y: 0, width: natW, height: natH };
  }
  let w;
  let h;
  if (natW / natH > ratioVal) {
    h = natH;
    w = Math.max(1, Math.min(natW, Math.round(natH * ratioVal)));
  } else {
    w = natW;
    h = Math.max(1, Math.min(natH, Math.round(natW / ratioVal)));
  }
  return {
    x: Math.round((natW - w) / 2),
    y: Math.round((natH - h) / 2),
    width: w,
    height: h,
  };
}

function clampRect(rect, natW, natH) {
  const minW = Math.min(24, natW);
  const minH = Math.min(24, natH);
  const w = Math.max(minW, Math.min(natW, Math.round(rect.width)));
  const h = Math.max(minH, Math.min(natH, Math.round(rect.height)));
  const x = Math.max(0, Math.min(natW - w, Math.round(rect.x)));
  const y = Math.max(0, Math.min(natH - h, Math.round(rect.y)));
  return { x, y, width: w, height: h };
}

function fitRectWithRatio(candidate, anchor, ratio, natW, natH) {
  const minW = Math.min(24, natW);
  const minH = Math.min(24, natH);

  let maxW = natW;
  let maxH = natH;

  if (anchor.left === 'fixed') {
    maxW = natW - anchor.x;
  } else if (anchor.right === 'fixed') {
    maxW = anchor.x2;
  }

  if (anchor.top === 'fixed') {
    maxH = natH - anchor.y;
  } else if (anchor.bottom === 'fixed') {
    maxH = anchor.y2;
  }

  let w = Math.max(minW, candidate.width);
  let h = w / ratio;
  if (h < minH) {
    h = minH;
    w = h * ratio;
  }
  if (w > maxW) {
    w = maxW;
    h = w / ratio;
  }
  if (h > maxH) {
    h = maxH;
    w = h * ratio;
  }

  let x = anchor.left === 'fixed' ? anchor.x : anchor.right === 'fixed' ? anchor.x2 - w : anchor.cx - w / 2;
  let y = anchor.top === 'fixed' ? anchor.y : anchor.bottom === 'fixed' ? anchor.y2 - h : anchor.cy - h / 2;

  x = Math.max(0, Math.min(natW - w, x));
  y = Math.max(0, Math.min(natH - h, y));

  return clampRect({ x, y, width: w, height: h }, natW, natH);
}

const HANDLES = [
  { key: 'nw', cursor: 'nwse-resize', style: { left: '-6px', top: '-6px' } },
  { key: 'n', cursor: 'ns-resize', style: { left: '50%', top: '-6px', transform: 'translateX(-50%)' } },
  { key: 'ne', cursor: 'nesw-resize', style: { right: '-6px', top: '-6px' } },
  { key: 'e', cursor: 'ew-resize', style: { right: '-6px', top: '50%', transform: 'translateY(-50%)' } },
  { key: 'se', cursor: 'nwse-resize', style: { right: '-6px', bottom: '-6px' } },
  { key: 's', cursor: 'ns-resize', style: { left: '50%', bottom: '-6px', transform: 'translateX(-50%)' } },
  { key: 'sw', cursor: 'nesw-resize', style: { left: '-6px', bottom: '-6px' } },
  { key: 'w', cursor: 'ew-resize', style: { left: '-6px', top: '50%', transform: 'translateY(-50%)' } },
];

export function createCropEditor({
  src,
  alt = 'Crop preview',
  aspectRatio = 'free',
  keepAspectRatio = true,
  rect = null,
  onRectChange,
  onNaturalSize,
}) {
  let natW = 0;
  let natH = 0;
  let currentRect = rect ? { ...rect } : null;
  let currentRatioKey = aspectRatio || 'free';
  let currentKeepAspect = keepAspectRatio !== false;
  let dragState = null;

  const img = el('img', {
    src,
    alt,
    draggable: 'false',
    className: 'block max-h-[440px] max-w-full select-none object-contain',
  });

  const readoutText = el(
    'div',
    { className: 'font-mono text-[11px] font-medium text-neutral-700 dark:text-neutral-300' },
    'Loading image preview...'
  );

  const originalText = el(
    'div',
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
        if (!natW || !natH) return;
        const ratioVal = resolveRatioValue(currentRatioKey, { width: natW, height: natH });
        currentRect = computeCenteredRect(natW, natH, ratioVal);
        applyOverlayStyle();
        emitRect();
      },
    },
    'Reset crop'
  );

  // Rule-of-thirds guide lines inside the crop frame.
  const gridLines = el(
    'div',
    { className: 'pointer-events-none absolute inset-0' },
    el('div', {
      className: 'absolute bottom-0 top-0 w-px bg-white/35',
      style: { left: '33.3333%' },
    }),
    el('div', {
      className: 'absolute bottom-0 top-0 w-px bg-white/35',
      style: { left: '66.6667%' },
    }),
    el('div', {
      className: 'absolute left-0 right-0 h-px bg-white/35',
      style: { top: '33.3333%' },
    }),
    el('div', {
      className: 'absolute left-0 right-0 h-px bg-white/35',
      style: { top: '66.6667%' },
    })
  );

  const cropBox = el(
    'div',
    {
      className: 'absolute border-2 border-white',
      style: {
        boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.58)',
        cursor: 'move',
        touchAction: 'none',
        display: 'none',
      },
    },
    gridLines
  );

  for (const h of HANDLES) {
    const isCorner = h.key.length === 2;
    const handleEl = el('div', {
      dataset: { handle: h.key },
      className: isCorner
        ? 'absolute h-3.5 w-3.5 rounded-sm border border-neutral-900 bg-white shadow'
        : 'absolute h-3 w-3 rounded-full border border-neutral-900 bg-white shadow',
      style: {
        ...h.style,
        cursor: h.cursor,
        touchAction: 'none',
      },
    });
    cropBox.appendChild(handleEl);
  }

  const stage = el(
    'div',
    { className: 'relative inline-block overflow-hidden rounded-lg leading-none' },
    img,
    cropBox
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
      el('div', { className: 'flex flex-wrap items-center gap-x-4 gap-y-1' }, readoutText, originalText),
      resetBtn
    )
  );

  function applyOverlayStyle() {
    if (!natW || !natH || !currentRect) {
      cropBox.style.display = 'none';
      return;
    }
    cropBox.style.display = 'block';
    cropBox.style.left = `${(currentRect.x / natW) * 100}%`;
    cropBox.style.top = `${(currentRect.y / natH) * 100}%`;
    cropBox.style.width = `${(currentRect.width / natW) * 100}%`;
    cropBox.style.height = `${(currentRect.height / natH) * 100}%`;
    readoutText.textContent = `Selection: ${currentRect.width} x ${currentRect.height} px (X: ${currentRect.x}, Y: ${currentRect.y})`;
    originalText.textContent = `Original: ${natW} x ${natH} px`;
  }

  function emitRect() {
    if (currentRect && typeof onRectChange === 'function') {
      onRectChange({ ...currentRect });
    }
  }

  function getActiveDragRatio(startRect) {
    const preset = resolveRatioValue(currentRatioKey, { width: natW, height: natH });
    if (preset) return preset;
    if (currentKeepAspect && startRect.height > 0) {
      return startRect.width / startRect.height;
    }
    return null;
  }

  cropBox.addEventListener('pointerdown', (e) => {
    if (!natW || !natH || !currentRect) return;
    const imgRect = img.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) return;

    e.preventDefault();
    e.stopPropagation();

    const targetHandle = e.target?.dataset?.handle || 'move';
    dragState = {
      handle: targetHandle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startRect: { ...currentRect },
      scaleX: natW / imgRect.width,
      scaleY: natH / imgRect.height,
      ratio: targetHandle === 'move' ? null : getActiveDragRatio(currentRect),
    };

    try {
      cropBox.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported.
    }
  });

  cropBox.addEventListener('pointermove', (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    e.preventDefault();

    const dx = (e.clientX - dragState.startX) * dragState.scaleX;
    const dy = (e.clientY - dragState.startY) * dragState.scaleY;
    const sr = dragState.startRect;
    const handle = dragState.handle;
    const ratio = dragState.ratio;

    if (handle === 'move') {
      currentRect = clampRect(
        {
          x: sr.x + dx,
          y: sr.y + dy,
          width: sr.width,
          height: sr.height,
        },
        natW,
        natH
      );
      applyOverlayStyle();
      emitRect();
      return;
    }

    const minW = Math.min(24, natW);
    const minH = Math.min(24, natH);
    let x1 = sr.x;
    let y1 = sr.y;
    let x2 = sr.x + sr.width;
    let y2 = sr.y + sr.height;

    if (handle.includes('w')) x1 = Math.max(0, Math.min(x2 - minW, sr.x + dx));
    if (handle.includes('e')) x2 = Math.min(natW, Math.max(x1 + minW, sr.x + sr.width + dx));
    if (handle.includes('n')) y1 = Math.max(0, Math.min(y2 - minH, sr.y + dy));
    if (handle.includes('s')) y2 = Math.min(natH, Math.max(y1 + minH, sr.y + sr.height + dy));

    if (!ratio) {
      currentRect = clampRect({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 }, natW, natH);
    } else {
      const hasW = handle.includes('w');
      const hasE = handle.includes('e');
      const hasN = handle.includes('n');
      const hasS = handle.includes('s');

      const anchor = {
        left: hasE && !hasW ? 'fixed' : null,
        right: hasW && !hasE ? 'fixed' : null,
        top: hasS && !hasN ? 'fixed' : null,
        bottom: hasN && !hasS ? 'fixed' : null,
        x: sr.x,
        x2: sr.x + sr.width,
        y: sr.y,
        y2: sr.y + sr.height,
        cx: sr.x + sr.width / 2,
        cy: sr.y + sr.height / 2,
      };

      const candW = x2 - x1;
      const candH = y2 - y1;
      let chosenW;
      if ((hasW || hasE) && (hasN || hasS)) {
        chosenW = Math.abs(dx) >= Math.abs(dy * ratio) ? candW : candH * ratio;
      } else if (hasW || hasE) {
        chosenW = candW;
      } else {
        chosenW = candH * ratio;
      }

      currentRect = fitRectWithRatio({ width: chosenW, height: chosenW / ratio }, anchor, ratio, natW, natH);
    }

    applyOverlayStyle();
    emitRect();
  });

  const endDrag = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    try {
      cropBox.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
    dragState = null;
  };

  cropBox.addEventListener('pointerup', endDrag);
  cropBox.addEventListener('pointercancel', endDrag);

  function initializeFromImage() {
    natW = img.naturalWidth || 0;
    natH = img.naturalHeight || 0;
    if (!natW || !natH) {
      readoutText.textContent = 'Preview unavailable for this image format';
      originalText.textContent = '';
      cropBox.style.display = 'none';
      return;
    }

    if (typeof onNaturalSize === 'function') {
      onNaturalSize({ width: natW, height: natH });
    }

    if (currentRect && currentRect.width > 0 && currentRect.height > 0) {
      currentRect = clampRect(currentRect, natW, natH);
    } else {
      const ratioVal = resolveRatioValue(currentRatioKey, { width: natW, height: natH });
      currentRect = computeCenteredRect(natW, natH, ratioVal);
    }

    applyOverlayStyle();
    emitRect();
  }

  img.addEventListener('load', initializeFromImage);
  img.addEventListener('error', () => {
    readoutText.textContent = 'Preview unavailable for this image format';
    originalText.textContent = '';
    cropBox.style.display = 'none';
  });

  if (img.complete && img.naturalWidth > 0) {
    initializeFromImage();
  }

  return {
    element: container,
    setRect(nextRect) {
      if (!natW || !natH || !nextRect) return;
      currentRect = clampRect(nextRect, natW, natH);
      applyOverlayStyle();
    },
    setKeepAspectRatio(val) {
      currentKeepAspect = Boolean(val);
    },
    applyAspectRatio(ratioKey) {
      currentRatioKey = ratioKey || 'free';
      if (!natW || !natH) return null;
      const ratioVal = resolveRatioValue(currentRatioKey, { width: natW, height: natH });
      if (!ratioVal) return currentRect;
      currentRect = computeCenteredRect(natW, natH, ratioVal);
      applyOverlayStyle();
      emitRect();
      return { ...currentRect };
    },
    getNaturalSize() {
      return natW && natH ? { width: natW, height: natH } : null;
    },
  };
}
