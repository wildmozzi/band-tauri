import type { ReactNode } from 'react'
import { IconButton } from '../../shared/ui/kit/core'
import { Popover } from '../../shared/ui/kit/Popover'

export interface SiteMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 패널의 크기·스크롤(SiteHeader.module.css) */
  className: string
  children: ReactNode
}

/**
 * 좁은 머리글의 메뉴 버튼과 그 아래 패널(kit Popover — 포커스 이동·Esc·바깥 누르기·Tab으로 나가기·버튼 다시 누르기로 닫기).
 * 지연 조각이다: 넓은 화면(대부분의 PC)은 받지 않고, 좁은 머리글이 처음 그려질 때 받는다(SiteHeader의 useSiteMenu) — 첫 화면 JS에 Popover를 싣지 않는다.
 */
export function SiteMenu({ open, onOpenChange, className, children }: SiteMenuProps) {
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      label="메뉴"
      align="end"
      className={className}
      trigger={(props) => <IconButton {...props} touch icon="menu" aria-label="메뉴" />}
    >
      {children}
    </Popover>
  )
}
