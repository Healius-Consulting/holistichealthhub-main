import { useLayoutEffect, useState, type RefObject } from 'react';

const MIN_WIDTH = 280;

/**
 * A chart plot's content width in pixels. It is read before the first paint, so the chart
 * never draws at the fallback width and then jumps, and is watched for resizes after that.
 * `mountKey` changes whenever the plot element is put back (after the table view, or when
 * data arrives), so the watcher follows the new element.
 */
export function usePlotWidth(ref: RefObject<HTMLElement | null>, mountKey: unknown, fallback = 960): number {
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const style = getComputedStyle(el);
    const content = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (content > 0) setWidth(Math.max(MIN_WIDTH, Math.round(content)));
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(MIN_WIDTH, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, mountKey]);
  return width;
}
