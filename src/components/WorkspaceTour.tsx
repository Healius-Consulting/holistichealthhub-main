import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp, type Screen } from '../context/AppContext';
import { useModalFocus } from '../accessibility/useModalFocus';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { WORKSPACE_TOUR_STEPS } from '../training/workspaceTour';
import { placeTourCard, tourNeedsScroll, tourSpotlight, type TourBox } from '../training/workspaceTourPlacement';
import { persistWorkspaceTourCompleted } from '../training/workspaceTourPersist';
import {
  markWorkspaceTourKnownUnset,
  subscribeWorkspaceTour,
  workspaceTourCompleted,
  workspaceTourReplayNonce,
} from '../training/workspaceTourPreferences';
import './WorkspaceTour.css';

/** How long a step waits for its page to show the target before showing the card on its own. */
const TARGET_WAIT_MS = 900;
/** How long a step waits for its specific target before settling for the page it is on. */
const PRIMARY_WAIT_MS = 450;

function firstTarget(ids: string[]) {
  for (const id of ids) {
    const node = document.querySelector<HTMLElement>(`[data-tour="${id}"]`);
    if (!node) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 && rect.height < 2) continue;
    return node;
  }
  return null;
}

function reducedMotion() {
  return document.documentElement.dataset.reducedMotion === 'true'
    || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export default function WorkspaceTour() {
  const { state, dispatch } = useApp();
  const [, setTick] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [spot, setSpot] = useState<TourBox | null>(null);
  // Looking for the step's target: the last spotlight stays put meanwhile, instead of flashing a centred card.
  const [searching, setSearching] = useState(true);
  const [cardSize, setCardSize] = useState({ width: 360, height: 200 });
  const targetRef = useRef<HTMLElement | null>(null);
  const completed = workspaceTourCompleted();

  useEffect(() => subscribeWorkspaceTour(() => setTick(value => value + 1)), []);

  useEffect(() => {
    markWorkspaceTourKnownUnset(isLocalPortalPreview);
  }, []);

  const active = completed === false;
  const replayNonce = workspaceTourReplayNonce();
  const step = WORKSPACE_TOUR_STEPS[stepIndex] ?? WORKSPACE_TOUR_STEPS[0];
  const cardRef = useModalFocus<HTMLDivElement>(active, () => persistWorkspaceTourCompleted(true));
  const last = stepIndex === WORKSPACE_TOUR_STEPS.length - 1;
  const goBack = useCallback(() => setStepIndex(index => Math.max(0, index - 1)), []);
  const goNext = useCallback(() => {
    if (last) persistWorkspaceTourCompleted(true);
    else setStepIndex(index => Math.min(WORKSPACE_TOUR_STEPS.length - 1, index + 1));
  }, [last]);

  useLayoutEffect(() => {
    setStepIndex(0);
    setSpot(null);
    setSearching(true);
    if (active) dispatch({ type: 'SET_SCREEN', screen: 'home' });
  }, [active, dispatch, replayNonce]);

  useEffect(() => {
    if (!active || !step) return;
    if (state.screen !== step.screen) dispatch({ type: 'SET_SCREEN', screen: step.screen as Screen });
  }, [active, dispatch, step, state.screen]);

  // Re-reads where the current target is (scrolling, resizing, content loading in).
  const measure = useCallback(() => {
    if (!active || !step) return;
    // Looked up each time: a step showing its page as a stand-in moves to the specific part once it renders.
    const node = firstTarget(step.targets);
    targetRef.current = node;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    setSpot(tourSpotlight({ top: rect.top, left: rect.left, width: rect.width, height: rect.height }, viewport()));
  }, [active, step]);

  // Each step: wait for its page to render the target, scroll it into view, then spotlight it.
  useEffect(() => {
    if (!active || !step) return;
    let cancelled = false;
    let frame = 0;
    const started = performance.now();
    targetRef.current = null;
    setSearching(true);
    const look = () => {
      if (cancelled) return;
      const elapsed = performance.now() - started;
      const node = firstTarget(elapsed < PRIMARY_WAIT_MS ? step.targets.slice(0, 1) : step.targets);
      if (node) {
        targetRef.current = node;
        const rect = node.getBoundingClientRect();
        const box = { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
        if (tourNeedsScroll(box, viewport())) {
          node.scrollIntoView({ block: box.height > window.innerHeight * 0.6 ? 'start' : 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        }
        setSpot(tourSpotlight(box, viewport()));
        setSearching(false);
        return;
      }
      if (elapsed > TARGET_WAIT_MS) {
        setSpot(null);
        setSearching(false);
        return;
      }
      frame = window.requestAnimationFrame(look);
    };
    frame = window.requestAnimationFrame(look);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [active, step]);

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(document.documentElement);
    if (targetRef.current) observer?.observe(targetRef.current);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [active, measure, searching]);

  // The card's real size, so it is placed fully on screen.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!active || !card) return;
    const read = () => setCardSize(current => (
      current.width === card.offsetWidth && current.height === card.offsetHeight ? current : { width: card.offsetWidth, height: card.offsetHeight }
    ));
    read();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    observer?.observe(card);
    return () => observer?.disconnect();
  }, [active, cardRef, stepIndex]);

  if (!active || !step) return null;

  const status = `Step ${stepIndex + 1} of ${WORKSPACE_TOUR_STEPS.length}`;
  const cardPlace = spot ? placeTourCard(spot, cardSize, viewport()) : null;
  // Only the very first card waits unseen for its page; later steps keep their card showing.
  const waiting = searching && !spot && stepIndex === 0;

  const card = (
    <div className="workspace-tour" role="presentation">
      <div className={`workspace-tour__catcher${spot ? '' : ' is-dimmed'}`} aria-hidden="true" />
      <div className={`workspace-tour__spot${spot ? '' : ' is-hidden'}`} style={spot ?? undefined} aria-hidden="true" />
      <div
        ref={cardRef}
        className={`workspace-tour__card${cardPlace ? '' : ' workspace-tour__card--solo'}${waiting ? ' is-waiting' : ''}`}
        style={cardPlace ?? undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-tour-title"
        aria-describedby="workspace-tour-body workspace-tour-status"
        tabIndex={-1}
        onKeyDown={event => {
          if (event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
          if (event.key === 'ArrowLeft') { event.preventDefault(); goBack(); }
        }}
      >
        <p id="workspace-tour-status" className="workspace-tour__status">{status}</p>
        <h2 id="workspace-tour-title">{step.title}</h2>
        <p id="workspace-tour-body">{step.body}</p>
        <div className="workspace-tour__actions">
          <button type="button" className="workspace-tour__skip" onClick={() => persistWorkspaceTourCompleted(true)}>
            Skip Tour
          </button>
          <div className="workspace-tour__nav">
            <button type="button" className="btn btn-secondary" disabled={stepIndex === 0} onClick={goBack}>
              Back
            </button>
            <button type="button" className="btn btn-primary" onClick={goNext}>
              {last ? 'Finish' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(card, document.body);
}
