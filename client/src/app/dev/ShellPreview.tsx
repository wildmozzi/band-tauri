import { lazy, Suspense, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { loadAuthPreview } from '../../features/auth'
import { loadRoomsPreview } from '../../features/rooms'
import { loadSettingsPreview } from '../../features/settings'
import { useHideAppChrome } from '../../shared/lib/appChrome'
import { NotFound } from '../NotFound'
import { AppFrame } from '../shell/AppFrame'
import { SiteHeader } from '../shell/SiteHeader'
import { useCompactHeader } from '../shell/useCompactHeader'

const SCREENS = ['home', 'rooms', 'create-room', 'auth', 'profile', 'audio-settings', 'not-found'] as const
const DIALOGS = ['none', 'my-rooms', 'room-edit', 'audio-settings', 'echo'] as const
// 오디오 설정 상태 — 값의 뜻은 features/settings/dev/previewState.ts
const AUDIO = ['ready', 'web', 'loading', 'error', 'device-missing', 'testing', 'measuring', 'measured', 'unstable', 'in-room'] as const
const UPDATES = ['none', 'up-to-date', 'available', 'ready', 'deferred', 'downloading', 'installing', 'error'] as const
const ECHOES = ['idle', 'waiting', 'measured', 'error'] as const
const USERS = ['guest', 'member'] as const
const LISTS = ['ready', 'empty', 'loading', 'error'] as const
const CREATE_RESULTS = ['waiting', 'fails'] as const
const AUTH_STATES = ['ready', 'loading', 'error', 'success', 'info', 'unconfigured', 'checking'] as const
const PROFILE_TABS = ['info', 'follow', 'plan', 'theme', 'support'] as const
const PLANS = ['free', 'standard', 'pro'] as const
const BUSY = ['none', 'saving', 'uploading'] as const
const THEMES = ['dark', 'light'] as const
const ACCOUNT = { email: 'doyun@example.com', photoUrl: null }
const nothing = () => {}

// 기능별 미리보기(화면과 가짜 값)는 따로 받는다 — 운영 빌드에는 그 묶음이 없다
const RoomListPreview = lazy(() => loadRoomsPreview().then((m) => ({ default: m.RoomListPreview })))
const CreateRoomPreview = lazy(() => loadRoomsPreview().then((m) => ({ default: m.CreateRoomPreview })))
const MyRoomsPreview = lazy(() => loadRoomsPreview().then((m) => ({ default: m.MyRoomsPreview })))
const RoomEditPreview = lazy(() => loadRoomsPreview().then((m) => ({ default: m.RoomEditPreview })))
const AuthPreview = lazy(() => loadAuthPreview!().then((m) => ({ default: m.AuthPreview })))
// 프로필은 기능 전체가 지연 묶음이다
const ProfilePreview = lazy(async () => ({ default: (await (await import('../../features/profile')).loadProfilePreview!()).ProfilePreview }))
const AudioSettingsPreview = lazy(() => loadSettingsPreview().then((m) => ({ default: m.AudioSettingsPreview })))
const UpdateBannerPreview = lazy(() => loadSettingsPreview().then((m) => ({ default: m.UpdateBannerPreview })))
const EchoMeasurePreview = lazy(() => loadSettingsPreview().then((m) => ({ default: m.EchoMeasurePreview })))

/**
 * 홈 화면과 요금제 표시는 라우트 표(첫 묶음)가 만들어 넘긴다. 이 묶음이 home·payment 기능을 직접 import하면 번들러가 그 기능을
 * 첫 묶음에서 따로 떼어 내고, 따로 압축된 만큼 첫 화면 JS가 커진다(e2e/bundle-budget에서 약 2.3 kB).
 * 합주실(rooms)은 이미 따로 묶인 기능이라 그 공개 API로 미리보기 묶음을 받는다.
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
 * ?screen=home(기본) | rooms | create-room | auth | profile | audio-settings | not-found
 * ?user=guest(기본) | member — 머리글의 계정 영역, 홈의 내 요금제, 목록의 로그인 안내가 바뀐다(요금제는 무료로 보인다)
 * ?list=ready(기본) | empty | loading | error — 합주실 목록과 내 합주실의 상태
 * ?dialog=my-rooms | room-edit — 고른 화면 위에 내 합주실 / 방 설정 대화상자를 열어 둔다(닫기·저장은 아무 일도 하지 않는다)
 * ?create=waiting(기본) | fails — 방 만들기를 제출했을 때 기다리는 모습 / 실패한 모습(서버로 보내지 않는다)
 * ?auth=ready(기본) | loading | error | success | info | unconfigured | checking — 로그인 화면의 상태(checking은 로그인 확인 중 표시)
 * ?tab=info(기본) | follow | plan | theme | support, ?plan=free(기본) | standard | pro, ?busy=none(기본) | saving | uploading — 프로필의 탭·요금제·처리 중
 * ?screen=audio-settings 또는 ?dialog=audio-settings — 오디오 설정 화면 / 머리글의 오디오 설정 창(엔진 없이 가짜 값)
 *   &audio=ready(기본) | web | loading | error | device-missing | testing | measuring | measured | unstable | in-room
 * ?update=up-to-date | available | ready | deferred | downloading | installing | error — 설정 화면의 앱 업데이트 절과, 화면 아래 앱 업데이트 알림
 *   (알림은 available·ready·deferred·downloading·installing일 때만 뜬다)
 * ?dialog=echo&echo=idle(기본) | waiting | measured | error — 합주실의 에코 측정 대화상자
 * ?theme=dark(기본) | light
 * ?app=desktop — 데스크톱 앱 안의 머리글(서비스 이름 옆 "Web" 표시 없음)
 * 실제 앱 틀은 숨기고(appChrome) 테마를 건 컨테이너 안에 같은 틀을 다시 그린다 — 실제 틀은 화면을 다 옮길 때까지 항상 다크다.
 * 머리글의 로그아웃·오디오 설정은 아무 일도 하지 않는다. 창 폭을 900px 아래로 줄이면 좁은 머리글(메뉴 버튼)이 된다.
 */
export function ShellPreview({ planBadge, home, homeMember }: ShellPreviewProps) {
  const [params] = useSearchParams()
  const pick = <T extends string>(options: readonly T[], key: string): T => options.find((o) => o === params.get(key)) ?? options[0]
  const screen = pick(SCREENS, 'screen')
  const signedIn = pick(USERS, 'user') === 'member'
  const list = pick(LISTS, 'list')
  const dialog = pick(DIALOGS, 'dialog')
  const audio = pick(AUDIO, 'audio')
  const update = pick(UPDATES, 'update')
  const compact = useCompactHeader()
  useHideAppChrome()

  return (
    <div data-theme={pick(THEMES, 'theme')} data-testid="shell-preview">
      <AppFrame
        nested
        header={
          <SiteHeader account={signedIn ? ACCOUNT : null} plan={planBadge} compact={compact} nativeApp={params.get('app') === 'desktop'} onOpenAudioSettings={nothing} onSignOut={nothing} />
        }
      >
        <Suspense fallback={null}>
          {screen === 'home' && (signedIn ? homeMember : home)}
          {screen === 'rooms' && <RoomListPreview list={list} signedIn={signedIn} />}
          {screen === 'create-room' && <CreateRoomPreview fails={pick(CREATE_RESULTS, 'create') === 'fails'} />}
          {screen === 'auth' && <AuthPreview state={pick(AUTH_STATES, 'auth')} />}
          {screen === 'profile' && <ProfilePreview initialTab={pick(PROFILE_TABS, 'tab')} plan={pick(PLANS, 'plan')} busy={pick(BUSY, 'busy')} />}
          {screen === 'audio-settings' && <AudioSettingsPreview state={audio} layout="page" update={update} />}
          {screen === 'not-found' && <NotFound />}
          {dialog === 'my-rooms' && <MyRoomsPreview list={list} />}
          {dialog === 'room-edit' && <RoomEditPreview />}
          {dialog === 'audio-settings' && <AudioSettingsPreview state={audio} layout="dialog" update={update} />}
          {dialog === 'echo' && <EchoMeasurePreview state={pick(ECHOES, 'echo')} />}
          <UpdateBannerPreview update={update} />
        </Suspense>
      </AppFrame>
    </div>
  )
}
