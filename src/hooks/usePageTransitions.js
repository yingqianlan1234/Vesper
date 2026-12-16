import { useLayoutEffect, useRef, useState } from 'react';

const easeOut = 'cubic-bezier(0.22, 0.82, 0.32, 1)';
const stretchEasing = 'cubic-bezier(0.28, 0.12, 0.26, 1)';
const selectors = {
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

export function usePageTransitions(view, settingsSection) {
  const appRef = useRef(null);
  const surfaceRef = useRef(null);
  const previousView = useRef(view);
  const previousPage = useRef(null);
  const morphAnimations = useRef([]);
  const pageAnimation = useRef(null);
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
    const dock = app.querySelector('.nr-dock-island');
    const library = app.querySelector('.lw-library');
    const libraryLayers = [library, app.querySelector('.library-bar'), app.querySelector('.nr-top-center')].filter(Boolean);
    const toStage = view === 'stage';
    const fromStage = from === 'stage';
    const morphsDock = (from === 'library' && toStage) || (fromStage && view === 'library');

    const oldAnimations = morphAnimations.current;
    // Sample a stretch in flight so reversing midway keeps the same contour.
    const inFlightShape = oldAnimations.length && surface
      ? shapeFrame(surface.getBoundingClientRect(), Number.parseFloat(getComputedStyle(surface).borderRadius))
      : null;
    const inFlightContent = oldAnimations.length && stage ? getComputedStyle(stage).opacity : null;
    const inFlightLibrary = oldAnimations.length && library ? getComputedStyle(library).opacity : null;
    oldAnimations.forEach(animation => animation.cancel());
    morphAnimations.current = [];
    if (view !== 'stage') setKeepLibrary(view === 'library');

    if (!morphsDock || !dock || !canAnimate(stage) || !canAnimate(surface)) {
      if (toStage) setKeepLibrary(false);
      setKeepStage(false);
      return;
    }
    const capsule = dock.getBoundingClientRect();
    if (!capsule.width || !capsule.height) {
      if (toStage) setKeepLibrary(false);
      setKeepStage(false);
      return;
    }
    if (toStage) setKeepStage(true);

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
    const stretchDuration = toStage ? 290 : 250;
    const duration = inFlightShape && distance > 0
      ? Math.max(150, stretchDuration * Math.min(1, travel / distance))
      : stretchDuration;
    const geometryTiming = { duration, easing: stretchEasing, fill: 'both' };
    const opacityTiming = { duration, fill: 'both' };

    const reveal = [
      { opacity: 0, offset: 0 },
      { opacity: 0, offset: 0.22 },
      { opacity: 1, offset: 0.76 },
      { opacity: 1, offset: 1 },
    ];
    const backdrop = [
      { opacity: 1, offset: 0 },
      { opacity: 1, offset: 0.12 },
      { opacity: 0, offset: 0.76 },
      { opacity: 0, offset: 1 },
    ];
    const contentFrames = toStage ? reveal : reverse(reveal);
    const backdropFrames = toStage ? backdrop : reverse(backdrop);
    if (inFlightContent !== null) {
      contentFrames[0] = { opacity: inFlightContent, offset: 0 };
      contentFrames[1] = { ...contentFrames[1], opacity: inFlightContent };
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
      // The surface owns the spatial motion. Moving the record deck again
      // underneath makes it look like it slides away from the rising shell.
      ...libraryLayers.map(layer => layer.animate(backdropFrames, opacityTiming)),
    ].filter(Boolean);
    morphAnimations.current = animations;
    const settle = () => {
      if (!appRef.current || morphAnimations.current !== animations) return;
      if (fromStage) setKeepStage(false);
      if (toStage) setKeepLibrary(false);
    };
    shape.finished.then(settle, settle);
  }, [view]);

  useLayoutEffect(() => {
    const hasOutgoingLayer = view === 'stage' ? libraryVisible : keepStage;
    if (hasOutgoingLayer) return;
    morphAnimations.current.forEach(animation => animation.cancel());
    morphAnimations.current = [];
  }, [keepStage, libraryVisible, view]);

  useLayoutEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const cancel = () => {
      const running = morphAnimations.current;
      morphAnimations.current = [];
      for (const animation of running) animation.cancel();
      pageAnimation.current?.cancel();
      pageAnimation.current = null;
      return running.length > 0;
    };
    const finishNow = () => {
      if (!cancel()) return;
      const current = previousView.current;
      setKeepStage(current === 'stage');
      setKeepLibrary(current === 'library');
    };
    const onVisibility = () => { if (document.hidden) finishNow(); };
    const onMotion = () => { if (motion?.matches) finishNow(); };
    // Resize invalidates the measured clip; do not stretch from stale bounds.
    window.addEventListener('resize', finishNow);
    document.addEventListener('visibilitychange', onVisibility);
    motion?.addEventListener?.('change', onMotion);
    return () => {
      window.removeEventListener('resize', finishNow);
      document.removeEventListener('visibilitychange', onVisibility);
      motion?.removeEventListener?.('change', onMotion);
      cancel();
    };
  }, []);

  useLayoutEffect(() => {
    const prior = previousPage.current;
    previousPage.current = { view, settingsSection };
    // The library remains interactive while its rows are replaced or paged in.
    if (view === 'library' || !prior || (prior.view === view && prior.settingsSection === settingsSection)) return;
    if (morphAnimations.current.length) return;

    const selector = view === 'settings' && prior.view === view ? '.nr-settings-panel' : selectors[view];
    const page = appRef.current.querySelector(selector);
    if (!canAnimate(page)) return;
    const animation = page.animate([
      { opacity: 0.78, transform: `translateY(${view === 'stage' ? 6 : 3}px)` },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: view === 'stage' ? 230 : 180, easing: easeOut });
    pageAnimation.current = animation;
    return () => {
      if (pageAnimation.current === animation) pageAnimation.current = null;
      animation.cancel();
    };
  }, [view, settingsSection]);

  return { appRef, surfaceRef, keepStage, libraryVisible };
}
