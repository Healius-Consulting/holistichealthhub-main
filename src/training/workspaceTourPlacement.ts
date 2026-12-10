/** Where the tour's spotlight and card sit on screen. Pure, so it can be tested without a browser. */

export interface TourBox { top: number; left: number; width: number; height: number }
export interface TourSize { width: number; height: number }

/** Margin kept between the spotlight or card and the edge of the window. */
export const TOUR_EDGE = 8;
const SPOT_PAD = 8;

/**
 * The part of a target that is on screen, padded, and kept inside the window. A target taller
 * than the window (a whole table) is cut at the edges instead of running off them.
 * Null when none of it is on screen.
 */
export function tourSpotlight(target: TourBox, viewport: TourSize): TourBox | null {
  const top = Math.max(TOUR_EDGE, target.top - SPOT_PAD);
  const left = Math.max(TOUR_EDGE, target.left - SPOT_PAD);
  const bottom = Math.min(viewport.height - TOUR_EDGE, target.top + target.height + SPOT_PAD);
  const right = Math.min(viewport.width - TOUR_EDGE, target.left + target.width + SPOT_PAD);
  if (bottom - top < 16 || right - left < 16) return null;
  return { top, left, width: right - left, height: bottom - top };
}

/** Whether the target needs scrolling to be seen: any part of it is off screen and it would fit. */
export function tourNeedsScroll(target: TourBox, viewport: TourSize, header = 72) {
  const offTop = target.top < header;
  const offBottom = target.top + target.height > viewport.height - 24;
  if (!offTop && !offBottom) return false;
  // A target taller than the window is fine once its top is in view.
  if (target.height > viewport.height - header - 24) return target.top < header || target.top > viewport.height * 0.4;
  return true;
}

/**
 * The card's position for a spotlight, using the card's real size: below it, else above, else
 * beside it, else in the bottom-right corner over the spotlight. Always fully on screen.
 */
export function placeTourCard(spot: TourBox, card: TourSize, viewport: TourSize, gap = 12): { top: number; left: number } {
  const edge = 12;
  const maxLeft = Math.max(edge, viewport.width - card.width - edge);
  const maxTop = Math.max(edge, viewport.height - card.height - edge);
  const clampLeft = (value: number) => Math.min(Math.max(edge, value), maxLeft);
  const clampTop = (value: number) => Math.min(Math.max(edge, value), maxTop);

  const below = spot.top + spot.height + gap;
  if (below + card.height <= viewport.height - edge) return { top: below, left: clampLeft(spot.left) };
  const above = spot.top - gap - card.height;
  if (above >= edge) return { top: above, left: clampLeft(spot.left) };
  const right = spot.left + spot.width + gap;
  if (right + card.width <= viewport.width - edge) return { top: clampTop(spot.top), left: right };
  const leftSide = spot.left - gap - card.width;
  if (leftSide >= edge) return { top: clampTop(spot.top), left: leftSide };
  return { top: maxTop, left: maxLeft };
}
