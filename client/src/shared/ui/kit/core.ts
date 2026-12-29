/**
 * 새 디자인 부품 중 웹 첫 화면 묶음(앱 틀·홈·합주실 목록·웹 관람 화면)이 쓰는 것. 첫 화면 묶음에 실리는 코드는 여기서 import한다 —
 * 전체 입구(index.ts)를 거치면 첫 화면이 쓰지 않는 부품(팝업·탭·숫자 입력 등)까지 첫 화면 JS에 실린다(e2e/bundle-budget).
 * 지연 묶음(데스크톱 앱 화면, 누를 때 받는 조각, 미리보기)은 index.ts에서 import한다. 부품을 여기로 옮길 때는 첫 화면 JS 크기를 본다.
 * 이 입구는 글꼴을 받지 않는다 — 앱 틀(app/shell/AppFrame)이 뜰 때 loadUiFonts()를 부르고, 틀 없이 뜨는 조각(미니 플레이어 등)은 스스로 부른다.
 */
import base from './base.module.css'

export { Avatar } from './Avatar'
export { Icon } from './Icon'
export { ICON_NAMES, type IconName } from './iconPaths'
export { IconButton } from './IconButton'
export { KeyLed } from './KeyLed'
export { LevelRing } from './LevelRing'
export { paintLevelRing } from './paintLevelRing'
export { LoadFailedNotice } from './LoadFailedNotice'
export { Meter, type MeterHandle } from './Meter'
export { Notice } from './Notice'
export { Panel } from './Panel'
export { ScrollRow } from './ScrollRow'
export { Slider } from './Slider'
export { StatusDot } from './StatusDot'
export { Tag } from './Tag'
export { TextInput } from './TextInput'
export { UiButton } from './UiButton'
export { uiButtonClass } from './uiButtonClass'
export { loadUiFonts } from './loadUiFonts'

/** 새 화면의 맨 바깥에 거는 클래스: 글꼴과 같은 폭 숫자(안쪽에 상속) */
export const uiText = base.text
/** 부품이 아닌 조작 요소(링크, 스크롤되는 영역)에 거는 키보드 포커스 선 — 부품과 같은 모양 */
export const uiFocusRing = base.focusRing
