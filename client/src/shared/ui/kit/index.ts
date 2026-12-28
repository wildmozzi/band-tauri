/**
 * 새 디자인 부품 (UI 개편). --ui-* 토큰만 쓰고 스타일은 부품마다 *.module.css에 둔다(docs/frontend-architecture.md 스타일 규칙).
 * 전체 입구다: 웹 첫 화면 묶음에 실리는 코드는 core.ts에서 import한다(이 파일을 거치면 아래 부품까지 첫 화면에 실린다).
 */
import { loadUiFonts } from './loadUiFonts'

export * from './core'
export { Checkbox } from './Checkbox'
export { Dialog } from './Dialog'
export { FormField, FormGroup, type FieldControlProps, type GroupNameProps } from './FormField'
export { Knob } from './Knob'
export { NumberField } from './NumberField'
export { Popover } from './Popover'
export { RuleLabel } from './RuleLabel'
export { Select, type SelectOption } from './Select'
export { Switch } from './Switch'
export { TabPanel, Tabs, type TabItem } from './Tabs'
export { TextArea } from './TextArea'
export { useFocusInvalid } from './useFocusInvalid'

// 부품 묶음이 처음 실릴 때 글꼴을 받기 시작한다
if (import.meta.env.MODE !== 'test') void loadUiFonts()
