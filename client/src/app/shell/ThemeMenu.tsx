import { IconButton } from '../../shared/ui/kit/core'
import { Popover } from '../../shared/ui/kit/Popover'
import type { ThemePreference } from '../../shared/lib/theme'
import { ThemeChoices } from '../../shared/ui/theme/ThemeChoices'
import { THEME_CHOICE_INFO } from '../../shared/ui/theme/themeChoiceInfo'

export interface ThemeMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  preference: ThemePreference
  onChange: (preference: ThemePreference) => void
  /** 패널의 크기(SiteHeader.module.css) */
  className: string
}

/**
 * 넓은 머리글의 테마 버튼(지금 고른 값의 선 아이콘)과 그 아래 작은 팝업(kit Popover — 포커스 이동·Esc·바깥 누르기·Tab으로 나가기·버튼 다시 누르기로 닫기).
 * 팝업은 고른 항목에 포커스를 두고 열린다 — 키보드로 열면 바로 화살표로 고른다. 고르면 바로 적용되고 팝업은 열린 채다(바뀐 화면을 보고 닫는다).
 * 지연 조각이다(headerParts) — 첫 화면 JS에 Popover를 싣지 않는다. 받기 전에는 SiteHeader가 같은 모양의 버튼을 세워 둔다.
 */
export function ThemeMenu({ open, onOpenChange, preference, onChange, className }: ThemeMenuProps) {
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      label="테마"
      align="end"
      className={className}
      trigger={(props) => <IconButton {...props} touch icon={THEME_CHOICE_INFO[preference].icon} aria-label="테마" />}
    >
      <ThemeChoices layout="list" value={preference} onChange={onChange} aria-label="화면 테마" autoFocus />
    </Popover>
  )
}
