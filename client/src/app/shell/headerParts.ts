/**
 * 머리글의 지연 조각 묶음: 좁은 머리글의 메뉴(SiteMenu), 넓은 머리글의 테마 팝업(ThemeMenu), 메뉴 패널 안의 테마 고르기(ThemeChoices).
 * 셋 다 kit Popover나 고르기 부품을 쓰므로 첫 화면 JS에 싣지 않고 머리글이 처음 그려질 때 받는다(SiteHeader의 useHeaderParts).
 */
export { SiteMenu } from './SiteMenu'
export { ThemeMenu } from './ThemeMenu'
export { ThemeChoices } from '../../shared/ui/theme/ThemeChoices'
