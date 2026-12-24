import { lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react'
import { loadAuthPreview } from '../../features/auth'
// 타입만 — 결제 기능(첫 묶음)을 이 묶음에서 import하지 않는다(이유는 ShellPreviewProps)
import type { PaymentPreviewProps } from '../../features/payment'
import { loadRoomsPreview } from '../../features/rooms'
import { loadSettingsPreview } from '../../features/settings'
import { useHideAppChrome } from '../../shared/lib/appChrome'
import { usePreviewQuery } from '../../shared/lib/usePreviewQuery'
import type { ThemePreference } from '../../shared/lib/theme'
import { NotFound } from '../NotFound'
import { AppFrame } from '../shell/AppFrame'
import { SiteHeader } from '../shell/SiteHeader'
import { useCompactHeader } from '../shell/useCompactHeader'

const SCREENS = ['home', 'rooms', 'create-room', 'auth', 'profile', 'audio-settings', 'community', 'post', 'post-create', 'post-edit', 'karaoke', 'karaoke-virtual', 'recording', 'mix', 'pricing', 'payment', 'payment-success', 'payment-fail', 'not-found'] as const
const DIALOGS = ['none', 'my-rooms', 'room-edit', 'audio-settings', 'echo', 'delete-post', 'premium'] as const
// 오디오 설정 상태 — 값의 뜻은 features/settings/dev/previewState.ts
const AUDIO = ['ready', 'web', 'loading', 'error', 'device-missing', 'testing', 'measuring', 'measured', 'unstable', 'in-room'] as const
const UPDATES = ['none', 'up-to-date', 'available', 'ready', 'deferred', 'downloading', 'installing', 'error'] as const
const ECHOES = ['idle', 'waiting', 'measured', 'error'] as const
const USERS = ['guest', 'member', 'author'] as const
const LISTS = ['ready', 'empty', 'loading', 'error'] as const
const CREATE_RESULTS = ['waiting', 'fails'] as const
const AUTH_STATES = ['ready', 'loading', 'error', 'success', 'info', 'unconfigured', 'checking'] as const
const PROFILE_TABS = ['info', 'follow', 'plan', 'theme', 'support'] as const
const PLANS = ['free', 'standard', 'pro'] as const
const BUSY = ['none', 'saving', 'uploading'] as const
/** 프로필 보안 구역의 결과 안내(P2-34 ④) */
const SECURITY = ['none', 'done', 'failed'] as const
// 글 상세의 상태 — 값의 뜻은 features/community/dev/CommunityPreview.tsx
const POST_STATES = ['ready', 'loading', 'error', 'comments-error', 'missing'] as const
// 노래방의 상태 — 값의 뜻은 features/demo-karaoke/dev/KaraokePreview.tsx
const STEMS = ['idle', 'picked', 'separating', 'failed', 'loaded', 'playing'] as const
const HISTORY = ['closed', 'open', 'long'] as const
const SCORES = ['none', 'midi', 'sheet'] as const
// 녹음 화면의 상태 — 값의 뜻은 features/demo-recording/dev/RecordingPreview.tsx
const RECORDINGS = ['idle', 'recording', 'preview', 'error'] as const
// 결제 화면의 상태 — 값의 뜻은 features/payment/dev/PaymentPreview.tsx
const PAY = ['idle', 'agreed', 'processing'] as const
const RESULTS = ['paid', 'no-params', 'login', 'confirming', 'checking', 'unauthorized', 'timeout', 'failed'] as const
const FAILS = ['info', 'none'] as const
const CHANGES = ['none', 'upgrade', 'extend', 'downgrade', 'scheduled'] as const
const PAYMENT_SCREENS = ['pricing', 'payment', 'payment-success', 'payment-fail'] as const
const THEMES = ['dark', 'light'] as const
/** ?app=desktop — 데스크톱 앱 안의 머리글 */
const APPS = ['desktop'] as const
/** 이 미리보기가 읽는 주소 이름 전부 — 여기 없는 이름이 오면 콘솔 오류(usePreviewQuery) */
const QUERY_KEYS = ['screen', 'user', 'list', 'dialog', 'audio', 'update', 'echo', 'create', 'auth', 'tab', 'plan', 'busy', 'change', 'security', 'post', 'stems', 'history', 'score', 'rec', 'pay', 'result', 'fail', 'theme', 'app'] as const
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
// 커뮤니티도 기능 전체가 지연 묶음이다
const loadCommunityPreview = async () => (await import('../../features/community')).loadCommunityPreview!()
const CommunityListPreview = lazy(async () => ({ default: (await loadCommunityPreview()).CommunityListPreview }))
const PostDetailPreview = lazy(async () => ({ default: (await loadCommunityPreview()).PostDetailPreview }))
const PostFormPreview = lazy(async () => ({ default: (await loadCommunityPreview()).PostFormPreview }))
// 노래방도 기능 전체가 지연 묶음이다(Tone.js·악보)
const KaraokePreview = lazy(async () => ({ default: (await (await import('../../features/demo-karaoke')).loadKaraokePreview!()).KaraokePreview }))
// 데모(녹음·Mix Lab)도 기능 전체가 지연 묶음이다. Mix Lab은 서버·장치를 쓰지 않아 실제 화면을 그대로 그린다
const RecordingPreview = lazy(async () => ({ default: (await (await import('../../features/demo-recording')).loadRecordingPreview!()).RecordingPreview }))
const MixLab = lazy(async () => ({ default: (await import('../../features/demo-mixlab')).MixLab }))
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
  /** 결제 화면 미리보기(지연 — 미리보기 조각만 따로 받는다) */
  paymentPreview: ComponentType<PaymentPreviewProps>
}


/**
 * 앱 틀 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 사이트 머리글·바닥글과 그 안의 화면을 가짜 값으로 그린다.
 * ?screen=home(기본) | rooms | create-room | auth | profile | audio-settings | community | post | post-create | post-edit | karaoke | karaoke-virtual | recording | mix | pricing | payment | payment-success | payment-fail | not-found
 * ?user=guest(기본) | member | author — 머리글의 계정 영역, 홈의 내 요금제, 목록의 로그인 안내가 바뀐다(요금제는 무료로 보인다).
 *   글 상세는 member면 댓글을 쓸 수 있고, author면 글과 첫 댓글의 작성자다(수정·삭제)
 * ?list=ready(기본) | empty | loading | error — 합주실 목록과 내 합주실, 커뮤니티 목록의 상태
 * ?post=ready(기본) | loading | error | comments-error | missing — 글 상세의 상태(?dialog=delete-post는 삭제 확인을 열어 둔다)
 * ?screen=karaoke — 노래방의 음악재생 방: &stems=idle(기본) | picked | separating | failed | loaded | playing, &history=closed(기본) | open(분리 기록, &list=…) | long(기록 40개),
 *   &user=member면 분리 기록 버튼이 보인다. ?screen=karaoke-virtual — 가상음악: &score=none(기본) | midi | sheet(악보를 진짜로 그린다), &busy=uploading
 * ?dialog=my-rooms | room-edit — 고른 화면 위에 내 합주실 / 방 설정 대화상자를 열어 둔다(닫기·저장은 아무 일도 하지 않는다)
 * ?create=waiting(기본) | fails — 방 만들기를 제출했을 때 기다리는 모습 / 실패한 모습(서버로 보내지 않는다)
 * ?auth=ready(기본) | loading | error | success | info | unconfigured | checking — 로그인 화면의 상태(checking은 로그인 확인 중 표시)
 * ?tab=info(기본) | follow | plan | theme | support, ?plan=free(기본) | standard | pro, ?busy=none(기본) | saving | uploading — 프로필의 탭·요금제·처리 중
 *   (busy는 글쓰기·수정의 처리 중에도 쓴다: saving = 저장 중, uploading = 이미지 올리는 중), ?security=none(기본) | done | failed — 내 정보 탭 보안 구역의 결과 안내
 * ?screen=audio-settings 또는 ?dialog=audio-settings — 오디오 설정 화면 / 머리글의 오디오 설정 창(엔진 없이 가짜 값)
 *   &audio=ready(기본) | web | loading | error | device-missing | testing | measuring | measured | unstable | in-room
 * ?update=up-to-date | available | ready | deferred | downloading | installing | error — 설정 화면의 앱 업데이트 절과, 화면 아래 앱 업데이트 알림
 *   (알림은 available·ready·deferred·downloading·installing일 때만 뜬다)
 * ?dialog=echo&echo=idle(기본) | waiting | measured | error — 합주실의 에코 측정 대화상자
 * ?screen=recording&rec=idle(기본) | recording | preview | error — 녹음 데모의 상태(마이크 없이 정해 둔 값)
 * ?screen=pricing — 요금제(?plan=free|standard|pro는 지금 요금제), ?screen=payment&pay=idle(기본) | agreed | processing — 결제(?plan=pro면 Pro, 아니면 Standard),
 *   ?screen=payment-success&result=paid(기본) | no-params | login | confirming | checking | unauthorized | timeout | failed, ?screen=payment-fail&fail=info(기본) | none,
 *   ?dialog=premium — 프리미엄 안내 대화상자(버튼은 아무 일도 하지 않는다)
 * ?theme=dark(기본) | light
 * ?app=desktop — 데스크톱 앱 안의 머리글(서비스 이름 옆 "Web" 표시 없음)
 * 실제 앱 틀은 숨기고(appChrome) 테마를 건 컨테이너 안에 같은 틀을 다시 그린다 — 미리보기의 테마는 주소가 정하고 실제 테마(시스템 설정·고른 값)와 따로다.
 * 머리글의 로그아웃·오디오 설정은 아무 일도 하지 않고, 테마 고르기는 고른 표시만 바꾼다(처음은 시스템 설정). 창 폭을 900px 아래로 줄이면 좁은 머리글(메뉴 버튼)이 된다.
 */
export function ShellPreview({ planBadge, home, homeMember, paymentPreview: PaymentPreview }: ShellPreviewProps) {
  const { pick, pickOptional } = usePreviewQuery(QUERY_KEYS)
  const screen = pick(SCREENS, 'screen')
  const user = pick(USERS, 'user')
  const signedIn = user !== 'guest'
  const list = pick(LISTS, 'list')
  const dialog = pick(DIALOGS, 'dialog')
  const audio = pick(AUDIO, 'audio')
  const update = pick(UPDATES, 'update')
  const compact = useCompactHeader()
  // 머리글의 테마 고르기는 이 미리보기 안의 값만 바꾼다(고른 표시만 — 미리보기의 테마는 주소의 ?theme=이 정한다)
  const [themeChoice, setThemeChoice] = useState<ThemePreference>('system')
  useHideAppChrome()

  return (
    <div data-theme={pick(THEMES, 'theme')} data-testid="shell-preview">
      <AppFrame
        nested
        header={
          <SiteHeader account={signedIn ? ACCOUNT : null} plan={planBadge} compact={compact} nativeApp={pickOptional(APPS, 'app') !== null} theme={{ preference: themeChoice, onChange: setThemeChoice }} onOpenAudioSettings={nothing} onSignOut={nothing} />
        }
      >
        <Suspense fallback={null}>
          {screen === 'home' && (signedIn ? homeMember : home)}
          {screen === 'rooms' && <RoomListPreview list={list} signedIn={signedIn} />}
          {screen === 'create-room' && <CreateRoomPreview fails={pick(CREATE_RESULTS, 'create') === 'fails'} />}
          {screen === 'auth' && <AuthPreview state={pick(AUTH_STATES, 'auth')} />}
          {screen === 'profile' && <ProfilePreview initialTab={pick(PROFILE_TABS, 'tab')} plan={pick(PLANS, 'plan')} busy={pick(BUSY, 'busy')} scheduled={pick(CHANGES, 'change') === 'scheduled'} security={pick(SECURITY, 'security')} />}
          {screen === 'audio-settings' && <AudioSettingsPreview state={audio} layout="page" update={update} />}
          {screen === 'community' && <CommunityListPreview list={list} />}
          {screen === 'post' && <PostDetailPreview state={pick(POST_STATES, 'post')} user={user} deleteOpen={dialog === 'delete-post'} />}
          {(screen === 'post-create' || screen === 'post-edit') && <PostFormPreview mode={screen === 'post-edit' ? 'edit' : 'create'} busy={pick(BUSY, 'busy')} />}
          {(screen === 'karaoke' || screen === 'karaoke-virtual') && (
            <KaraokePreview
              tab={screen === 'karaoke' ? 'music-room' : 'virtual'}
              stems={pick(STEMS, 'stems')}
              signedIn={signedIn}
              historyOpen={pick(HISTORY, 'history') !== 'closed'}
              longHistory={pick(HISTORY, 'history') === 'long'}
              list={list}
              score={pick(SCORES, 'score')}
              uploading={pick(BUSY, 'busy') === 'uploading'}
            />
          )}
          {screen === 'recording' && <RecordingPreview state={pick(RECORDINGS, 'rec')} />}
          {screen === 'mix' && <MixLab />}
          {(PAYMENT_SCREENS.some((s) => s === screen) || dialog === 'premium') && (
            <PaymentPreview
              screen={PAYMENT_SCREENS.find((s) => s === screen) ?? null}
              plan={pick(PLANS, 'plan')}
              pay={pick(PAY, 'pay')}
              result={pick(RESULTS, 'result')}
              fail={pick(FAILS, 'fail')}
              change={pick(CHANGES, 'change')}
              premium={dialog === 'premium'}
            />
          )}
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
