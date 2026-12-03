import type { IconName } from '../kit/core'
import type { ThemePreference } from '../../lib/theme'

/**
 * 테마 고르기 하나하나의 이름과 선 아이콘. 첫 화면 묶음(머리글의 테마 버튼 아이콘)이 쓰므로 고르기 부품(ThemeChoices — 지연 묶음)과 따로 둔다
 */
export const THEME_CHOICE_INFO: Record<ThemePreference, { readonly label: string; readonly icon: IconName }> = {
  system: { label: '시스템 설정', icon: 'monitor' },
  dark: { label: '다크', icon: 'moon' },
  light: { label: '라이트', icon: 'sun' },
}
