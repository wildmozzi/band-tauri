/** 앱 전역 알림 줄·확인 창 (브라우저 alert·confirm·prompt 대신 — eslint가 그것들을 막는다). 그리는 자리는 앱 루트의 NoticeHost */
export { askConfirm, showCopyText, showNotice, type ConfirmOptions, type NoticeTone } from './noticeStore'
export { NoticeHost } from './NoticeHost'
export { useAskConfirm, useNoticeAnchor } from './hooks'
