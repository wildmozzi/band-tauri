import type { ReactElement } from 'react'

/** 20×20 격자의 선 아이콘. 선 굵기·색은 Icon이 준다(채움이 필요한 것만 fill="currentColor") */
export const ICON_PATHS = {
  metronome: <><path d="M7.4 3h5.2l3 14H4.4z" /><path d="M5.5 12.5h9M10 12.5l5-7.5" /></>,
  record: <circle cx="10" cy="10" r="5" fill="currentColor" stroke="none" />,
  play: <path d="M6.5 4.2v11.6L15.8 10z" />,
  stop: <rect x="5" y="5" width="10" height="10" rx="1.5" />,
  volume: <><path d="M3 8v4h3l4 3.5v-11L6 8z" /><path d="M13 7.5a3.6 3.6 0 0 1 0 5M15.2 5.2a6.8 6.8 0 0 1 0 9.6" /></>,
  mute: <><path d="M3 8v4h3l4 3.5v-11L6 8z" /><path d="m13.2 7.8 4.4 4.4m0-4.4-4.4 4.4" /></>,
  mic: <><rect x="7.5" y="2.5" width="5" height="9" rx="2.5" /><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" /></>,
  micOff: <path d="M12.5 8.5V5a2.5 2.5 0 0 0-4.8-.95M7.5 7.5V9a2.5 2.5 0 0 0 3.9 2.07M4.5 9.5a5.5 5.5 0 0 0 8.6 4.5M15.2 11.3a5.5 5.5 0 0 0 .3-1.8M10 15v2.5M3 3l14 14" />,
  headphones: <><path d="M3.5 13v-2.5a6.5 6.5 0 0 1 13 0V13" /><rect x="3" y="11.5" width="3.5" height="5.5" rx="1.2" /><rect x="13.5" y="11.5" width="3.5" height="5.5" rx="1.2" /></>,
  settings: <><path d="M8.56 4.59 8.75 2.71h2.5l.19 1.88 1.37.57 1.46-1.2 1.77 1.77-1.2 1.46.57 1.37 1.88.19v2.5l-1.88.19-.57 1.37 1.2 1.46-1.77 1.77-1.46-1.2-1.37.57-.19 1.88h-2.5l-.19-1.88-1.37-.57-1.46 1.2-1.77-1.77 1.2-1.46-.57-1.37-1.88-.19v-2.5l1.88-.19.57-1.37-1.2-1.46 1.77-1.77 1.46 1.2z" /><circle cx="10" cy="10" r="2.3" /></>,
  leave: <path d="M11.5 3h-7v14h7M8.5 10H17M14 7l3 3-3 3" />,
  user: <><circle cx="10" cy="6.5" r="3.2" /><path d="M3.8 17a6.2 6.2 0 0 1 12.4 0" /></>,
  users: <><circle cx="7.5" cy="7" r="2.8" /><path d="M2 16.5a5.5 5.5 0 0 1 11 0M12.8 4.4a2.8 2.8 0 0 1 0 5.2M15 11.6a5.5 5.5 0 0 1 3 4.9" /></>,
  userPlus: <><circle cx="8" cy="6.5" r="3.2" /><path d="M2 17a6 6 0 0 1 12 0M15.5 6.5v5M13 9h5" /></>,
  chat: <path d="M3 4h14v9.5H9L5.5 17v-3.5H3z" />,
  heart: <path d="M10 16.5s-6.5-3.9-6.5-8.6A3.4 3.4 0 0 1 10 6a3.4 3.4 0 0 1 6.5 1.9c0 4.7-6.5 8.6-6.5 8.6z" />,
  send: <path d="M17 3 8.5 11.5M17 3l-5 14-3.5-5.5L3 8z" />,
  close: <path d="m5 5 10 10M15 5 5 15" />,
  check: <path d="m4.5 10.5 3.7 3.7 7.3-8" />,
  menu: <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />,
  more: <><circle cx="4.5" cy="10" r="1.3" fill="currentColor" stroke="none" /><circle cx="10" cy="10" r="1.3" fill="currentColor" stroke="none" /><circle cx="15.5" cy="10" r="1.3" fill="currentColor" stroke="none" /></>,
  warning: <path d="M10 3.2 2.5 16.5h15zM10 8.2v4M10 14.3v.1" />,
  info: <><circle cx="10" cy="10" r="7" /><path d="M10 9.2v4.3M10 6.6v.1" /></>,
  link: <path d="m8.2 11.8 3.6-3.6M9 6l2-2a3.5 3.5 0 0 1 5 5l-2 2M11 14l-2 2a3.5 3.5 0 0 1-5-5l2-2" />,
  copy: <><rect x="7" y="7" width="10" height="10" rx="1.5" /><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7" /></>,
  search: <><circle cx="9" cy="9" r="5.5" /><path d="m13 13 4 4" /></>,
  plus: <path d="M10 4v12M4 10h12" />,
  back: <path d="m12.5 4-6 6 6 6" />,
  crown: <path d="M3.5 15.5h13l1-8.5-4.2 3L10 4.5 6.7 10 2.5 7z" />,
  folder: <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3.6l1.8 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z" />,
  swap: <path d="M4 7h11.5M12.5 4l3 3-3 3M16 13H4.5M7.5 10l-3 3 3 3" />,
  lock: <><rect x="4.5" y="9" width="11" height="8" rx="1.5" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></>,
  download: <path d="M10 3v9.5M6 9l4 4 4-4M4 16.5h12" />,
  refresh: <path d="M16.2 10.5a6.2 6.2 0 1 1-1.9-5M15.5 2.8v3.4h-3.4" />,
  broadcast: <><circle cx="10" cy="8" r="1.6" /><path d="M10 9.6V17M6.6 11.4a4.8 4.8 0 0 1 0-6.8M13.4 4.6a4.8 4.8 0 0 1 0 6.8M4.2 13.8a8.2 8.2 0 0 1 0-11.6M15.8 2.2a8.2 8.2 0 0 1 0 11.6" /></>,
} satisfies Record<string, ReactElement>

export type IconName = keyof typeof ICON_PATHS
export const ICON_NAMES = Object.keys(ICON_PATHS) as IconName[]
