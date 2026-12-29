import { clear, el, icon } from './dom.js';

export function createCommandPalette({ getCommands }) {
  let isOpen = false;
  let selectedIndex = 0;
  let filtered = [];

  const searchInput = el('input', {
    type: 'text',
    placeholder: 'Jump to a tool or command...',
    autocomplete: 'off',
    className:
      'w-full bg-transparent text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500 sm:text-base',
    'aria-label': 'Search tools or actions',
  });

  const listEl = el('div', {
    className: 'max-h-72 space-y-1 overflow-y-auto p-2',
    role: 'listbox',
  });

  const footerKbdClass =
    'rounded border border-neutral-200 bg-white px-1 py-0.5 font-semibold dark:border-carbon-700 dark:bg-carbon-800';

  const backdrop = el(
    'div',
    {
      className:
        'fixed inset-0 z-50 hidden items-start justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-sm',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Command palette',
    },
    el(
      'div',
      {
        className:
          'w-full max-w-lg overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-2xl dark:border-carbon-800 dark:bg-carbon-900',
      },
      el(
        'div',
        {
          className:
            'flex items-center gap-3 border-b border-neutral-100 px-4 py-3 dark:border-carbon-800',
        },
        icon('Search', 'h-5 w-5 shrink-0 text-neutral-400 dark:text-neutral-500'),
        searchInput,
        el(
          'kbd',
          {
            className:
              'hidden shrink-0 items-center rounded border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold text-neutral-400 dark:border-carbon-700 dark:bg-carbon-800 dark:text-neutral-500 sm:inline-flex',
          },
          'Esc'
        )
      ),
      listEl,
      el(
        'div',
        {
          className:
            'flex items-center justify-between border-t border-neutral-100 bg-neutral-50/70 px-4 py-2 text-[11px] text-neutral-500 dark:border-carbon-800 dark:bg-carbon-950/60 dark:text-neutral-400',
        },
        el('span', { className: 'inline-flex items-center gap-1.5' }, el('kbd', { className: footerKbdClass }, '↑↓'), 'Navigate'),
        el('span', { className: 'inline-flex items-center gap-1.5' }, el('kbd', { className: footerKbdClass }, '↵'), 'Open'),
        el('span', { className: 'inline-flex items-center gap-1.5' }, el('kbd', { className: footerKbdClass }, 'Esc'), 'Close')
      )
    )
  );

  document.body.appendChild(backdrop);

  function close() {
    isOpen = false;
    backdrop.classList.add('hidden');
    backdrop.classList.remove('flex');
    searchInput.value = '';
  }

  function renderList() {
    clear(listEl);
    if (filtered.length === 0) {
      listEl.appendChild(
        el(
          'div',
          { className: 'px-3 py-8 text-center text-sm text-neutral-500 dark:text-neutral-400' },
          'No matching tool or action.'
        )
      );
      return;
    }

    let lastGroup = null;
    filtered.forEach((cmd, idx) => {
      if (cmd.group && cmd.group !== lastGroup) {
        lastGroup = cmd.group;
        listEl.appendChild(
          el(
            'div',
            {
              className:
                'px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500',
            },
            cmd.group
          )
        );
      }

      const active = idx === selectedIndex;
      const itemBtn = el(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': active ? 'true' : 'false',
          className: `flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
            active
              ? 'bg-accent/10 text-accent dark:bg-accent/15'
              : 'text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-carbon-800'
          }`,
          onClick: () => {
            close();
            cmd.run();
          },
          onMouseenter: () => {
            if (selectedIndex !== idx) {
              selectedIndex = idx;
              renderList();
            }
          },
        },
        el(
          'div',
          {
            className: active
              ? 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent dark:bg-accent/20'
              : 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/[0.08] text-accent dark:bg-accent/15',
          },
          icon(cmd.icon || 'ArrowRightLeft', 'h-4 w-4')
        ),
        el(
          'div',
          { className: 'min-w-0 flex-1' },
          el('div', { className: 'truncate text-sm font-semibold' }, cmd.title),
          cmd.description
            ? el(
                'div',
                {
                  className: 'truncate text-xs text-neutral-500 dark:text-neutral-400',
                },
                cmd.description
              )
            : null
        ),
        cmd.shortcut
          ? el(
              'kbd',
              {
                className:
                  'rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-carbon-800 dark:text-neutral-400',
              },
              cmd.shortcut
            )
          : active
            ? icon('CornerDownLeft', 'h-4 w-4 shrink-0 opacity-60')
            : null
      );

      listEl.appendChild(itemBtn);
    });
  }

  function filterCommands() {
    const q = searchInput.value.trim().toLowerCase();
    const all = getCommands();
    if (!q) {
      filtered = all;
    } else {
      filtered = all.filter((cmd) => {
        const hay = `${cmd.group || ''} ${cmd.title} ${cmd.description || ''} ${cmd.keywords || ''}`.toLowerCase();
        return q.split(/\s+/).every((part) => hay.includes(part));
      });
    }
    selectedIndex = 0;
    renderList();
  }

  function open() {
    isOpen = true;
    backdrop.classList.remove('hidden');
    backdrop.classList.add('flex');
    filterCommands();
    requestAnimationFrame(() => searchInput.focus());
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  searchInput.addEventListener('input', filterCommands);

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        selectedIndex = (selectedIndex + 1) % filtered.length;
        renderList();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        selectedIndex = (selectedIndex - 1 + filtered.length) % filtered.length;
        renderList();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[selectedIndex];
      if (target) {
        close();
        target.run();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      close();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      toggle();
    } else if (e.key === 'Escape' && isOpen) {
      close();
    }
  });

  return { open, close, toggle };
}
