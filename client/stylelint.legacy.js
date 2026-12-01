/**
 * 아직 새 디자인으로 옮기지 않은 화면의 CSS — Stylelint가 검사하지 않는다.
 * 파일 이름을 하나씩 적는다(glob 금지). 화면을 옮기는 PR에서 옛 CSS를 지우고 여기서도 뺀다.
 * 줄이기만 한다: 도입 때의 목록(stylelint.legacy-baseline.json, 고치지 않음)에 없는 파일을 더하면 lint가 실패한다.
 */
export const LEGACY_CSS = [
  'src/app/App.css',
  'src/app/index.css',
  'src/features/auth/Auth.css',
  'src/features/auth/AuthChecking.css',
  'src/features/community/communityFeed.css',
  'src/features/community/communityList.css',
  'src/features/community/communityTouch.css',
  'src/features/demo-karaoke/Karaoke.css',
  'src/features/demo-karaoke/MusicRoom.css',
  'src/features/demo-karaoke/karaokeGlobal.css',
  'src/features/demo-mixlab/MixLab.css',
  'src/features/demo-recording/Recording.css',
  'src/features/payment/Payment.css',
  'src/features/payment/PremiumModal.css',
  'src/features/payment/Pricing.css',
  'src/features/payment/paymentGlobal.css',
  'src/features/profile/Profile.css',
  'src/features/profile/profileDetails.css',
  'src/features/profile/profileGlobal.css',
  'src/features/rooms/CreateRoom.css',
  'src/features/rooms/MyRoomsModal.css',
  'src/features/settings/AudioSettings.css',
  'src/features/settings/AudioSettingsPage.css',
  'src/features/settings/DevServerSettings.css',
  'src/features/settings/DiagnosticsExport.css',
  'src/features/settings/LatencyMeasure.css',
  'src/features/settings/UpdateNotice.css',
  'src/features/settings/audioSettingsPanel.css',
  'src/shared/ui/modal.css',
  'src/shared/ui/ui.css',
]
