import type React from 'react';
import { useEffect, useState } from 'react';

/**
 * Returns true only on devices with a fine hoverable pointer (mouse/trackpad)
 * when the user has not requested reduced motion.
 */
export function useInteractivePointer(reducedMotion: boolean): boolean {
  const [finePointer, setFinePointer] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const sync = () => setFinePointer(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  return !reducedMotion && finePointer;
}

/**
 * Updates per-card CSS custom properties directly on the DOM node
 * so cursor-following card spotlights cause zero React re-renders.
 */
export function updateCardSpotlight(
  e: React.PointerEvent<HTMLElement>,
  enabled: boolean
): void {
  if (!enabled || e.pointerType === 'touch') return;
  const el = e.currentTarget;
  const rect = el.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  el.style.setProperty('--spot-x', `${x.toFixed(1)}px`);
  el.style.setProperty('--spot-y', `${y.toFixed(1)}px`);
  el.style.setProperty('--spot-opacity', '1');
}

export function clearCardSpotlight(e: React.PointerEvent<HTMLElement>): void {
  e.currentTarget.style.setProperty('--spot-opacity', '0');
}
