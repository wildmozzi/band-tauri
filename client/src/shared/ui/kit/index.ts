/**
 * 새 디자인 부품 (UI 개편). --ui-* 토큰만 쓰고 스타일은 부품마다 *.module.css에 둔다(docs/frontend-architecture.md 스타일 규칙).
 * 옛 공용 부품(shared/ui)과 따로 둔다 — 옛 index.ts에 넣으면 아직 새 부품을 안 쓰는 첫 화면 묶음에 이 CSS가 실린다.
 */
import base from './base.module.css'
import { loadUiFonts } from './loadUiFonts'

export { Avatar } from './Avatar'
export { Checkbox } from './Checkbox'
export { Icon } from './Icon'
export { ICON_NAMES, type IconName } from './iconPaths'
export { IconButton } from './IconButton'
export { Meter, type MeterHandle } from './Meter'
export { Notice } from './Notice'
export { NumberField } from './NumberField'
export { Panel } from './Panel'
export { Popover } from './Popover'
export { Select, type SelectOption } from './Select'
export { Slider } from './Slider'
export { StatusDot } from './StatusDot'
export { TabPanel, Tabs, type TabItem } from './Tabs'
export { TextInput } from './TextInput'
export { UiButton } from './UiButton'
export { loadUiFonts } from './loadUiFonts'

/** 새 화면의 맨 바깥에 거는 클래스: 글꼴과 같은 폭 숫자(안쪽에 상속) */
export const uiText = base.text
/** 부품이 아닌 조작 요소(링크, 스크롤되는 영역)에 거는 키보드 포커스 선 — 부품과 같은 모양 */
export const uiFocusRing = base.focusRing

if (import.meta.env.MODE !== 'test') void loadUiFonts()
