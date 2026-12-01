/**
 * 새 디자인 부품 (UI 개편). --ui-* 토큰만 쓰고 클래스는 ui- 로 시작한다.
 * 옛 공용 부품(shared/ui)과 따로 둔다 — 옛 index.ts에 넣으면 아직 새 부품을 안 쓰는 첫 화면 묶음에 이 CSS가 실린다.
 */
import './kit.css'
import { loadUiFonts } from './loadUiFonts'

export { Avatar } from './Avatar'
export { Checkbox } from './Checkbox'
export { Icon } from './Icon'
export { ICON_NAMES, type IconName } from './iconPaths'
export { IconButton } from './IconButton'
export { Meter, type MeterHandle } from './Meter'
export { NumberField } from './NumberField'
export { Panel } from './Panel'
export { Popover } from './Popover'
export { Slider } from './Slider'
export { StatusDot } from './StatusDot'
export { TabPanel, Tabs, type TabItem } from './Tabs'
export { TextInput } from './TextInput'
export { UiButton } from './UiButton'
export { loadUiFonts } from './loadUiFonts'

if (import.meta.env.MODE !== 'test') void loadUiFonts()
