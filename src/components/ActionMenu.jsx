import { usePanelPresence } from '../hooks/useUiTiming.js';
import { Icon } from './Icons.jsx';
import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Render above scrolling lists without widening a row or clipping its last item.
export function ActionMenu({ label, className, trigger = <Icon name="moreVertical" />, children, disabled, keepMounted }) {
  const [open, setOpen] = useState(false);
  const present = usePanelPresence(open);
  const panelId = useId();
  const anchor = useRef(null);
  const panel = useRef(null);

  useLayoutEffect(() => {
    if (!open) return;
    const button = anchor.current;
    const box = panel.current;
    const close = () => setOpen(false);
    const outside = e => {
      if (!box.contains(e.target) && !button.contains(e.target)) close();
    };
    const place = () => {
      const rect = button.getBoundingClientRect();
      box.style.left = Math.max(8, Math.min(rect.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 8)) + 'px';
      box.style.top = (rect.bottom + box.offsetHeight + 12 <= window.innerHeight
        ? rect.bottom + 4 : Math.max(8, rect.top - box.offsetHeight - 4)) + 'px';
    };
    place();
    const items = () => Array.from(box.querySelectorAll('button:not(:disabled)'));
    items()[0]?.focus({ preventScroll: true });
    const key = e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape') e.preventDefault();
        e.stopPropagation();
        button.focus({ preventScroll: true });
        close();
      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const list = items();
        const next = list.indexOf(document.activeElement) + (e.key === 'ArrowUp' ? -1 : 1);
        list[e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (next + list.length) % list.length]?.focus();
      }
    };
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', outside, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', outside, true);
    };
  }, [open]);

  return <>
    <button type="button" ref={anchor} className={className + ' nr-action-trigger'}
      aria-label={label} title={label} aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={disabled}
      onClick={() => setOpen(value => !value)}
      onKeyDown={e => { if (e.key === 'ArrowDown' && !e.ctrlKey) { e.preventDefault(); setOpen(true); } }}>
      {trigger}
    </button>
    {(present || keepMounted) && createPortal(
      <div id={panelId} ref={panel} hidden={!present} inert={!open} role="group" aria-label={label} className="nr-action-menu"
        onClick={e => {
          if (!e.target.closest('button')) return;
          anchor.current?.focus({ preventScroll: true });
          setOpen(false);
        }}>
        {children}
      </div>, document.body)}
  </>;
}
