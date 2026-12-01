import { lazy, Suspense, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { filterRooms, loadPreviewRooms, RoomListView, useExpandedTags, type RoomListState } from '../../features/rooms'
import { useHideAppChrome } from '../../shared/lib/appChrome'
import { NotFound } from '../NotFound'
import { AppFrame } from '../shell/AppFrame'
import { SiteHeader } from '../shell/SiteHeader'
import { useCompactHeader } from '../shell/useCompactHeader'

const SCREENS = ['home', 'rooms', 'not-found'] as const
const USERS = ['guest', 'member'] as const
const LISTS = ['ready', 'empty', 'loading', 'error'] as const
const THEMES = ['dark', 'light'] as const
const ACCOUNT = { email: 'doyun@example.com', photoUrl: null }
const nothing = () => {}

type PreviewList = (typeof LISTS)[number]
type PreviewRooms = Parameters<typeof filterRooms>[0]

/**
 * 합주실 목록 화면을 가짜 방으로 그린다. 장르 고르기와 태그 펼치기는 실제처럼 움직이고,
 * 화면을 옮기는 버튼(내 합주실·새 합주실·방 코드 입장)은 아무 일도 하지 않는다.
 */
function RoomListPreview({ rooms, list, signedIn }: { rooms: PreviewRooms; list: PreviewList; signedIn: boolean }) {
  const [filter, setFilter] = useState('all')
  const { expandedTags, toggleTagsExpanded } = useExpandedTags()
  const shown = list === 'empty' ? [] : rooms
  const state: RoomListState = list === 'loading' || list === 'error' ? { status: list } : { status: 'ready', rooms: filterRooms(shown, filter), total: shown.length }
  return (
    <RoomListView
      list={state}
      filter={filter}
      onFilterChange={setFilter}
      onRetry={nothing}
      signedIn={signedIn}
      onOpenMyRooms={nothing}
      onCreateRoom={nothing}
      onJoinByCode={nothing}
      expandedTags={expandedTags}
      onToggleTags={toggleTagsExpanded}
    />
  )
}

// 가짜 방(데이터)만 따로 받는다 — 운영 빌드에는 그 묶음이 없다
const RoomListWithPreviewRooms = lazy(async () => {
  const { PREVIEW_ROOMS } = await loadPreviewRooms()
  return { default: (props: { list: PreviewList; signedIn: boolean }) => <RoomListPreview rooms={PREVIEW_ROOMS} {...props} /> }
})

/**
 * 홈 화면과 요금제 표시는 라우트 표(첫 묶음)가 만들어 넘긴다. 이 묶음이 home·payment 기능을 직접 import하면 번들러가 그 기능을
 * 첫 묶음에서 따로 떼어 내고, 따로 압축된 만큼 첫 화면 JS가 커진다(e2e/bundle-budget에서 약 2.3 kB).
 * 합주실 목록(rooms)은 이미 따로 묶인 기능이라 여기서 바로 import한다.
 */
export interface ShellPreviewProps {
  /** 머리글의 요금제 이름표 */
  planBadge: ReactNode
  /** 홈 화면: 로그인 전 */
  home: ReactNode
  /** 홈 화면: 로그인한 사용자(내 요금제 카드가 붙는다) */
  homeMember: ReactNode
}

/**
 * 앱 틀 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 사이트 머리글·바닥글과 그 안의 화면을 가짜 값으로 그린다.
 * ?screen=home(기본) | rooms | not-found
 * ?user=guest(기본) | member — 머리글의 계정 영역, 홈의 내 요금제, 목록의 로그인 안내가 바뀐다(요금제는 무료로 보인다)
 * ?list=ready(기본) | empty | loading | error — 합주실 목록의 상태
 * ?theme=dark(기본) | light
 * 실제 앱 틀은 숨기고(appChrome) 테마를 건 컨테이너 안에 같은 틀을 다시 그린다 — 실제 틀은 화면을 다 옮길 때까지 항상 다크다.
 * 머리글의 로그아웃·오디오 설정은 아무 일도 하지 않는다. 창 폭을 900px 아래로 줄이면 좁은 머리글(계정 메뉴 버튼)이 된다.
 */
export function ShellPreview({ planBadge, home, homeMember }: ShellPreviewProps) {
  const [params] = useSearchParams()
  const pick = <T extends string>(options: readonly T[], key: string): T => options.find((o) => o === params.get(key)) ?? options[0]
  const screen = pick(SCREENS, 'screen')
  const signedIn = pick(USERS, 'user') === 'member'
  const compact = useCompactHeader()
  useHideAppChrome()

  return (
    <div data-theme={pick(THEMES, 'theme')} data-testid="shell-preview">
      <AppFrame
        nested
        header={
          <SiteHeader account={signedIn ? ACCOUNT : null} plan={planBadge} compact={compact} onOpenAudioSettings={nothing} onSignOut={nothing} />
        }
      >
        {screen === 'home' ? (
          signedIn ? homeMember : home
        ) : screen === 'rooms' ? (
          <Suspense fallback={null}>
            <RoomListWithPreviewRooms list={pick(LISTS, 'list')} signedIn={signedIn} />
          </Suspense>
        ) : (
          <NotFound />
        )}
      </AppFrame>
    </div>
  )
}
