import { useLayoutEffect, useRef, useState } from 'react';

const easeOut = 'cubic-bezier(0.22, 1, 0.36, 1)';
const stretchEasing = 'cubic-bezier(0.36, 0.08, 0.64, 0.92)';
const stretchDuration = 500;
const selectors = {
  library: '.lw-library .content',
  settings: '.nr-settings-page',
  stage: '.nr-radio-stage',
};

const canAnimate = element => typeof element?.animate === 'function' &&
  !document.hidden && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function shapeFrame(rect, radius) {
  return { top: `${rect.top}px`, width: `${rect.width}px`, borderRadius: `${radius}px` };
}

function contentClip(frame, stage, bottom) {
  const width = Number.parseFloat(frame.width);
  const insetX = (stage.width - width) / 2;
  return `inset(${Number.parseFloat(frame.top) - stage.top}px ${insetX}px ${stage.bottom - bottom}px round ${frame.borderRadius})`;
}

const reverse = frames => [...frames].reverse().map(frame => ({ ...frame, offset: 1 - frame.offset }));

export function usePageTransitions(view, libraryPage, settingsSection) {
  const appRef = useRef(null);
  const surfaceRef = useRef(null);
  const previousView = useRef(view);
  const previousPage = useRef(null);
  const morphAnimations = useRef([]);
  const [keepStage, setKeepStage] = useState(false);
  const [keepLibrary, setKeepLibrary] = useState(view === 'library');
  const libraryVisible = view === 'library' || (view === 'stage' && keepLibrary);

  useLayoutEffect(() => {
    const from = previousView.current;
    previousView.current = view;
    if (from === view) return;

    const app = appRef.current;
    const surface = surfaceRef.current;
    const stage = app.querySelector(selectors.stage);
    const deck = stage?.querySelector('.nr-stage-deck');
    const dock = app.querySelector('.nr-dock-island');
    const library = app.querySelector('.lw-library');
    const libraryLayers = [library, app.querySelector('.library-bar'), app.querySelector('.nr-top-center')];
    const toStage = view === 'stage';
    const fromStage = from === 'stage';
    const involvesLibrary = from === 'library' || view === 'library';

    const oldAnimations = morphAnimations.current;
    // Sample a stretch in flight so reversing midway keeps the same contour.
    const inFlightShape = oldAnimations.length
      ? shapeFrame(surface.getBoundingClientRect(), Number.parseFloat(getComputedStyle(surface).borderRadius))
      : null;
    const inFlightContent = oldAnimations.length && stage ? getComputedStyle(stage).opacity : null;
    const inFlightDeck = oldAnimations.length && deck ? getComputedStyle(deck).transform : null;
    const inFlightLibrary = oldAnimations.length ? getComputedStyle(library).opacity : null;
    oldAnimations.forEach(animation => animation.cancel());
    morphAnimations.current = [];
    if (view !== 'stage') setKeepLibrary(view === 'library');

    if (!canAnimate(stage) || !canAnimate(surface) || !involvesLibrary) {
      if (toStage) setKeepLibrary(false);
      if (fromStage) setKeepStage(false);
      return;
    }
    if (toStage) setKeepStage(true);

    const capsule = dock.getBoundingClientRect();
    if (!capsule.width || !capsule.height) {
      if (toStage) setKeepLibrary(false);
      if (fromStage) setKeepStage(false);
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    const surfaceStyle = getComputedStyle(surface);
    const margin = Number.parseFloat(surfaceStyle.getPropertyValue('--nr-dock-margin'));
    const collapsed = shapeFrame(capsule, capsule.height / 2);
    const expanded = shapeFrame({
      width: Math.min(stageRect.width, app.clientWidth - 2 * margin),
      top: stageRect.top + Number.parseFloat(surfaceStyle.getPropertyValue('--nr-stage-surface-gap')),
    }, Number.parseFloat(surfaceStyle.getPropertyValue('--r-dialog')));
    const start = inFlightShape ?? (toStage ? collapsed : expanded);
    const end = toStage ? expanded : collapsed;
    const distance = Number.parseFloat(collapsed.top) - Number.parseFloat(expanded.top);
    const travel = Math.abs(Number.parseFloat(end.top) - Number.parseFloat(start.top));
    const duration = inFlightShape && distance > 0
      ? Math.max(110, stretchDuration * Math.min(1, travel / distance))
      : stretchDuration;
    const geometryTiming = { duration, easing: stretchEasing, fill: 'both' };
    const opacityTiming = { duration, fill: 'both' };

    const reveal = [
      { opacity: 0, offset: 0 },
      { opacity: 0, offset: 0.27 },
      { opacity: 1, offset: 0.7 },
      { opacity: 1, offset: 1 },
    ];
    const backdrop = [
      { opacity: 1, offset: 0 },
      { opacity: 1, offset: 0.24 },
      { opacity: 0, offset: 0.85 },
      { opacity: 0, offset: 1 },
    ];
    const deckRise = [
      { transform: 'translateY(32px)', offset: 0 },
      { transform: 'translateY(32px)', offset: 0.28 },
      { transform: 'translateY(0)', offset: 0.95 },
      { transform: 'translateY(0)', offset: 1 },
    ];
    const contentFrames = toStage ? reveal : reverse(reveal);
    const deckFrames = toStage ? deckRise : reverse(deckRise);
    const backdropFrames = toStage ? backdrop : reverse(backdrop);
    if (inFlightContent !== null) {
      contentFrames[0] = { opacity: inFlightContent, offset: 0 };
      contentFrames[1] = { ...contentFrames[1], opacity: inFlightContent };
    }
    if (inFlightDeck !== null) {
      deckFrames[0] = { transform: inFlightDeck, offset: 0 };
      deckFrames[1] = { ...deckFrames[1], transform: inFlightDeck };
    }
    if (inFlightLibrary !== null) {
      backdropFrames[0] = { opacity: inFlightLibrary, offset: 0 };
      backdropFrames[1] = { ...backdropFrames[1], opacity: inFlightLibrary };
    }

    const shape = surface.animate([start, end], geometryTiming);
    const animations = [
      shape,
      stage.animate([
        { clipPath: contentClip(start, stageRect, capsule.bottom) },
        { clipPath: contentClip(end, stageRect, capsule.bottom) },
      ], geometryTiming),
      stage.animate(contentFrames, opacityTiming),
      deck?.animate(deckFrames, opacityTiming),
      ...libraryLayers.map(layer => layer.animate(backdropFrames, opacityTiming)),
    ].filter(Boolean);
    morphAnimations.current = animations;
    shape.finished.then(() => {
      if (morphAnimations.current !== animations) return;
      if (fromStage) setKeepStage(false);
      if (toStage) setKeepLibrary(false);
    }, () => {});
  }, [view]);

  useLayoutEffect(() => {
    const hasOutgoingLayer = view === 'stage' ? libraryVisible : keepStage;
    if (hasOutgoingLayer) return;
    morphAnimations.current.forEach(animation => animation.cancel());
    morphAnimations.current = [];
  }, [keepStage, libraryVisible, view]);

  useLayoutEffect(() => () => {
    morphAnimations.current.forEach(animation => animation.cancel());
  }, []);

  useLayoutEffect(() => {
    const pageKey = view === 'library' ? libraryPage : view === 'settings' ? settingsSection : view;
    const prior = previousPage.current;
    if (pageKey === null && prior?.view === view) return;
    previousPage.current = { view, pageKey };
    if (!prior || (prior.view === view && prior.pageKey === pageKey)) return;
    if (morphAnimations.current.length) return;

    const selector = view === 'settings' && prior.view === view ? '.nr-settings-panel' : selectors[view];
    const page = appRef.current.querySelector(selector);
    if (!canAnimate(page)) return;
    const animation = page.animate([
      { opacity: 0.3, transform: `translateY(${view === 'stage' ? 10 : 6}px)` },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: view === 'stage' ? 280 : 220, easing: easeOut });
    return () => animation.cancel();
  }, [view, libraryPage, settingsSection]);

  return { appRef, surfaceRef, keepStage, libraryVisible };
}
