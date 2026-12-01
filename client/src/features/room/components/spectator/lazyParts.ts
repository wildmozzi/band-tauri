/**
 * 웹 관람 화면에서 누를 때만(또는 방장에게만) 필요한 조각 — 첫 화면 묶음에서 빼고 쓸 때 받는다(e2e/bundle-budget).
 * 대화상자는 여는 순간, 방장 도구(요청 팝업·연주자 메뉴)는 방장으로 들어왔을 때 받는다. 쓰는 쪽은 <Suspense fallback={null}>로 감싼다.
 * 데스크톱 앱 화면은 같은 조각을 정적으로 import한다(화면 묶음과 함께 받아 둔다).
 */
import { lazy } from 'react'

export const RoomInfoModal = lazy(() => import('../RoomInfoModal').then((m) => ({ default: m.RoomInfoModal })))
export const RoomSettingsModal = lazy(() => import('../RoomSettingsModal').then((m) => ({ default: m.RoomSettingsModal })))
export const RecordingsModal = lazy(() => import('../RecordingsModal').then((m) => ({ default: m.RecordingsModal })))
export const RequestsPopover = lazy(() => import('../RequestsPopover').then((m) => ({ default: m.RequestsPopover })))
export const PerformerMenu = lazy(() => import('../PerformerMenu').then((m) => ({ default: m.PerformerMenu })))
