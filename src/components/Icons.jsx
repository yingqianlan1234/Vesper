import React, { memo } from 'react';

// 24 px 网格；轮廓类图标留 2~3 px 光学边距，实心播控轮廓内收。
const speaker = <path d="M3 9.5Q3 9 4 9h3l4.3-3.6a.8.8 0 0 1 1.3.6v12a.8.8 0 0 1-1.3.6L7 15H4q-1 0-1-1Z" fill="currentColor" fillOpacity=".2" />;
const heart = 'M12 20.5C9.5 18.9 2.5 14.1 2.5 9a5 5 0 0 1 9.5-2.2A5 5 0 0 1 21.5 9c0 5.1-7 9.9-9.5 11.5Z';
const loop = <path d="M3 11v-.5A4 4 0 0 1 7 6.5h13.5l-3-3m3 3-3 3M21 13v.5a4 4 0 0 1-4 4H3.5l3 3m-3-3 3-3" />;
const sequential = <path d="M3 5.5h15M3 11.5h10m-10 6h18l-3.5-3.4m3.5 3.4-3.5 3.4" />;
const skip = <path fill="currentColor" stroke="none" d="M4.5 5.9c0-1.1 1.2-1.7 2.1-1.1L16 11q1.5 1 0 2l-9.4 6.2c-.9.6-2.1 0-2.1-1.1ZM18.6 4.5q1.3 0 1.3 1.3v12.4a1.3 1.3 0 0 1-2.6 0V5.8q0-1.3 1.3-1.3Z" />;
const ICONS = {
  vesper: (
    <>
      <path d="M2 18.5Q12 14 22 18.5" strokeOpacity=".9" />
      <path d="M14 1.8c1.3 4.9 2.1 5.7 7 7-4.9 1.3-5.7 2.1-7 7-1.3-4.9-2.1-5.7-7-7 4.9-1.3 5.7-2.1 7-7Z" fill="currentColor" stroke="none" />
    </>
  ),
  cloud: <path d="M8 18.5h9a4.5 4.5 0 1 0 0-9 6.5 6.5 0 0 0-12.6 1.3A4 4 0 0 0 6 18.5Z" />,
  artist: <><circle cx="12" cy="7.5" r="4" /><path d="M4 20.5a8.1 6.4 0 0 1 16 0" /></>,
  album: <><circle cx="12" cy="12" r="9.25" /><circle cx="12" cy="12" r="2.75" /><path d="M5.8 12a6.2 6.2 0 0 1 5-6" /></>,
  song: <><path d="M12 16.5v-13q1.5 3 5 4.2 4 1.5 2 5.6" /><ellipse cx="8" cy="17" rx="4" ry="3.4" fill="currentColor" /></>,
  play: <path fill="currentColor" stroke="none" d="M5.5 5.1c0-1.4 1.4-2.2 2.6-1.5l11.2 6.9q1.8 1.5 0 3L8.1 20.4c-1.2.7-2.6-.1-2.6-1.5Z" />,
  prev: <g transform="translate(24 0) scale(-1 1)">{skip}</g>,
  next: skip,
  mode: sequential,
  modeSequential: sequential,
  modeLoop: loop,
  modeRepeatOne: <>{loop}<path d="m10.5 10.5 2-1.25v5.5" /></>,
  modeShuffle: <path d="M3 17.5h2.4c6 0 7.2-11 13.2-11H21l-3-3m3 3-3 3M3 6.5h2.4q2.3 0 4.1 2.2m5 6.6q1.8 2.2 4.1 2.2H21l-3-3m3 3-3 3" />,
  volume: <>{speaker}<path d="M16 8.5a5 5 0 0 1 0 7m3-10a9.3 9.3 0 0 1 0 13" /></>,
  volumeLow: <>{speaker}<path d="M16 8.5a5 5 0 0 1 0 7" /></>,
  mute: <>{speaker}<path d="m16 9 5.5 6M16 15l5.5-6" /></>,
  queue: (
    <>
      <path d="M3 5.5h17M3 12h8M3 18.5h8" />
      <path d="M15 11q0-1 1-.4l5.5 3.6q.9.6 0 1.2L16 19q-1 .6-1-.4Z" fill="currentColor" stroke="none" />
    </>
  ),
  lyrics: (
    <>
      <rect x="4.5" y="6" width="2.4" height="12" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M9.6 7.4h9.8" />
      <path d="M9.6 12h7.6" />
      <path d="M9.6 16.6h5.4" />
    </>
  ),
  desktopLyric: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3.2" />
      <path d="M3.5 9.2h17" strokeOpacity="0.45" />
      <path d="M7.5 12.8h9" />
      <path d="M9.2 15.8h5.6" strokeOpacity="0.72" />
    </>
  ),
  settings: (
    <>
      <path d="m9.5 3 .5-.5h4l.5.5.5 2 1.6 1 2-.5.8.3 2 3.5-.1.7-1.6 1.5v1l1.6 1.5.1.7-2 3.5-.8.3-2-.5-1.6 1-.5 2-.5.5h-4l-.5-.5-.5-2-1.6-1-2 .5-.8-.3-2-3.5.1-.7 1.6-1.5v-1L1.7 10l-.1-.7 2-3.5.8-.3 2 .5L8 5Z" transform="translate(.4 0) scale(.97 1)" />
      <circle cx="12" cy="12" r="3.2" />
    </>
  ),
  refresh: <path d="M20.5 4v6h-6M20 9a8.4 8.4 0 1 0 .1 5" />,
  layers: <path d="m12 3 9.5 5-9.5 5-9.5-5L12 3Zm-9.5 9 9.5 5 9.5-5m-19 4 9.5 5 9.5-5" />,
  search: <><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></>,
  moon: (
    <path d="M18.6 14.4A7.1 7.1 0 0 1 9.6 5.4a7.1 7.1 0 1 0 9 9Z" />
  ),
  menu: (
    <>
      <path d="M4.8 7.2h14.4" />
      <path d="M4.8 12h14.4" />
      <path d="M4.8 16.8h10.4" />
    </>
  ),
  close: (
    <>
      <path d="m6.8 6.8 10.4 10.4" />
      <path d="m17.2 6.8-10.4 10.4" />
    </>
  ),
  heart: <path d={heart} />,
  moreVertical: (
    <g fill="currentColor" stroke="none">
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </g>
  ),
  heartFill: <path d={heart} fill="currentColor" />,
  dislike: (
    <>
      <path d="M12 19.6s-6.3-4.1-8.1-8.3C2.7 8.4 4.4 5.5 7.4 5.5c1.6 0 3.1.8 4.2 2" />
      <path d="M19.8 11.7c-1.1 2.7-4 5.4-6.3 7.1" />
      <path d="M20.2 8.2c-.4-1.6-1.8-2.7-3.6-2.7-1.1 0-2.1.4-2.9 1.1" />
      <path d="M4.5 4.5 19.5 19.5" />
    </>
  ),
  plus: (
    <>
      <path d="M12 4v16" />
      <path d="M4 12h16" />
    </>
  ),
  moment: (
    <>
      <path d="M6 5.6A1.6 1.6 0 0 1 7.6 4h8.8A1.6 1.6 0 0 1 18 5.6V20l-6-4-6 4Z" />
      <path d="M9.5 10.5v-1M12 12V8m2.5 2.5v-1" />
    </>
  ),
  trash: (
    <>
      <path d="M4.8 7.2h14.4" />
      <path d="M9.6 4.5h4.8" />
      <path d="M7.8 7.2v11.3a1.4 1.4 0 0 0 1.4 1.4h5.6a1.4 1.4 0 0 0 1.4-1.4V7.2" />
      <path d="M10.2 11v5" />
      <path d="M13.8 11v5" />
    </>
  ),
  lock: (
    <>
      <path d="M7.5 10.6V8.2a4.5 4.5 0 0 1 9 0v2.4" />
      <rect x="5.2" y="10.6" width="13.6" height="9.2" rx="2.2" />
      <circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  unlock: (
    <>
      <path d="M7.5 10.6V8.2a4.5 4.5 0 0 1 8.6-1.8" />
      <rect x="5.2" y="10.6" width="13.6" height="9.2" rx="2.2" />
      <circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.8" y="6.2" width="18.4" height="11.6" rx="2.4" />
      <path d="M6.4 10.2h1.2M10 10.2h1.2M13.6 10.2h1.2M17.2 10.2h.6" />
      <path d="M7.2 14h9.6" />
    </>
  ),
  folder: (
    <path d="M3.5 7.4a2 2 0 0 1 2-2h4.1l1.7 1.9h7.2a2 2 0 0 1 2 2v7.3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.4Z" />
  ),
  folderPlus: (
    <>
      <path d="M3.5 7.4a2 2 0 0 1 2-2h4.1l1.7 1.9h7.2a2 2 0 0 1 2 2v7.3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.4Z" />
      <path d="M12 10.8v4.6" />
      <path d="M9.7 13.1h4.6" />
    </>
  ),
  update: (
    <>
      <path d="M12 4.2v10.2" />
      <path d="m8.2 10.8 3.8 3.8 3.8-3.8" />
      <path d="M5 15.8v2.2a1.8 1.8 0 0 0 1.8 1.8h10.4a1.8 1.8 0 0 0 1.8-1.8v-2.2" />
    </>
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <path d="m8.8 12.2 2.2 2.2 4.4-4.6" />
    </>
  ),
  collection: (
    <>
      <rect x="4" y="6.8" width="16" height="12.4" rx="2.6" />
      <path d="M7.2 4.2h9.6" />
      <path d="M9.6 11.2h5.2" />
      <path d="M9.6 14.8h3.6" />
    </>
  ),
  sliders: (
    <>
      <path d="M5 7h14" />
      <circle cx="9" cy="7" r="1.9" fill="var(--nr-night-0, #0E1624)" />
      <path d="M5 12h14" />
      <circle cx="15" cy="12" r="1.9" fill="var(--nr-night-0, #0E1624)" />
      <path d="M5 17h14" />
      <circle cx="11" cy="17" r="1.9" fill="var(--nr-night-0, #0E1624)" />
    </>
  ),
  download: (
    <>
      <path d="M12 4.5v10" />
      <path d="m8.5 11.2 3.5 3.6 3.5-3.6" />
      <path d="M5.2 16.5v2a1.6 1.6 0 0 0 1.6 1.6h10.4a1.6 1.6 0 0 0 1.6-1.6v-2" />
    </>
  ),
  upload: (
    <>
      <path d="M12 14.5v-10" />
      <path d="m8.5 7.8 3.5-3.6 3.5 3.6" />
      <path d="M5.2 16.5v2a1.6 1.6 0 0 0 1.6 1.6h10.4a1.6 1.6 0 0 0 1.6-1.6v-2" />
    </>
  ),
  edit: (
    <>
      <path d="M4.8 19.2h3.4l9.7-9.7a2.1 2.1 0 0 0-3-3L5.2 16.2v3Z" />
      <path d="m13.3 8.1 2.8 2.8" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17 2.1 2.1 0 0 0 2.1-2.1c0-.5-.2-1-.5-1.3a2 2 0 0 1 1.5-3.3h2.1A3.8 3.8 0 0 0 21 10c0-3.7-4-6.5-9-6.5Z" />
      <circle cx="8" cy="10.2" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="11.2" cy="7.6" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="15.2" cy="8.4" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="9.25" />
      <path d="m16.5 7.5-2.7 6.3-6.3 2.7 2.7-6.3Z" strokeWidth="1.5" />
      <path d="m16.5 7.5-2.7 6.3-3.6-3.6Z" fill="currentColor" stroke="none" />
    </>
  ),
  radio: <><rect x="2.5" y="7.5" width="19" height="13" rx="3" /><circle cx="9" cy="14" r="3" />
    <path d="m5 7.5 13-5M15 12.5h3m-3 3h2" /></>,
  history: <path d="M3.5 4v5h5M4 8a8.8 8.8 0 1 1-.4 7M12 7.5v5l3 2" />,
  chevronDown: <path d="m5.5 9 6.5 6.5L18.5 9" />,
  arrowLeft: <path d="M21 12H3l6.5-6.5M3 12l6.5 6.5" />,
  timer: <><circle cx="12" cy="13.5" r="8" /><path d="M9.5 2h5m4 6 2-2M12 13.5l2.5-3.5" /></>,
  winMin: (
    <path d="M6.5 12h11" />
  ),
  winMax: (
    <rect x="6.5" y="6.5" width="11" height="11" rx="1.8" />
  ),
  winRestore: (
    <>
      <rect x="6" y="8.5" width="9.5" height="9.5" rx="1.6" />
      <path d="M9 6h7.2A1.8 1.8 0 0 1 18 7.8V15" />
    </>
  ),
  winClose: (
    <>
      <path d="m7.2 7.2 9.6 9.6" />
      <path d="m16.8 7.2-9.6 9.6" />
    </>
  ),
  grip: (
    <>
      <circle cx="9" cy="6.5" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="15" cy="6.5" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="9" cy="17.5" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="15" cy="17.5" r="1.25" fill="currentColor" stroke="none" />
    </>
  ),
  interlude: (
    <>
      <path d="M6 4.5v9l7-4.5Z" fill="currentColor" stroke="none" />
      <path d="M15 6h1.5a6 6 0 0 1 0 12H5m3.5-3.5L5 18l3.5 3.5" />
    </>
  ),
  playNext: (
    <>
      <path d="M5.5 7.5h7.5" />
      <path d="M5.5 12h11" />
      <path d="M5.5 16.5h7.5" />
      <path d="M17.5 4.8v6" />
      <path d="M14.8 7.4 17.5 4.7l2.7 2.7" />
    </>
  ),
  feedback: (
    <>
      <path d="M5.2 6.2h13.6a1.8 1.8 0 0 1 1.8 1.8v8a1.8 1.8 0 0 1-1.8 1.8H10.6L6 21v-3.2H5.2a1.8 1.8 0 0 1-1.8-1.8V8a1.8 1.8 0 0 1 1.8-1.8Z" />
      <path d="M8.5 11.2h7" />
      <path d="M8.5 14.3h4.5" />
    </>
  ),
};

export const Icon = memo(function Icon({ name, className = 'nr-icon' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICONS[name] || null}
    </svg>
  );
});
