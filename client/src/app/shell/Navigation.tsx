import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isNativeApp } from '../../native/engineEnv'
import { LATENCY_MEASURE_SECTION_ID, OPEN_AUDIO_SETTINGS_EVENT, OPEN_LATENCY_MEASURE_EVENT } from '../../native/audioSettingsEvents'
import { profilePhotoOf, useAuth, useAuthScreenPreload } from '../../features/auth'
import { PlanStatus } from '../../features/payment'
import { SignOutConfirm, useUndownloadedRecordingCount } from '../../features/room'
import { useTheme } from '../../shared/lib/useTheme'
import { AudioSettingsModal } from '../routeScreen'
import { SiteHeader } from './SiteHeader'
import { useCompactHeader } from './useCompactHeader'

/**
 * 사이트 머리글에 로그인 상태·로그아웃(내려받지 않은 녹음이 있으면 먼저 확인, P2-34 ③)·테마(앱 전역 컨트롤러 — 프로필의 테마 탭과 같은 값)·오디오 설정 창을 잇는다(모양은 SiteHeader).
 * hidden: 머리글은 그리지 않고 오디오 설정 창과 그 여는 이벤트만 남긴다(창 전체를 쓰는 화면, shared/lib/appChrome)
 */
export function Navigation({ hidden = false }: { hidden?: boolean }) {
  const { user, signOut } = useAuth()
  useAuthScreenPreload()
  const navigate = useNavigate()
  const compact = useCompactHeader()
  const { preference, setPreference } = useTheme()
  const [showAudioSettings, setShowAudioSettings] = useState(false)
  const undownloaded = useUndownloadedRecordingCount()
  const [confirmSignOut, setConfirmSignOut] = useState(false)

  // 메트로놈 패널의 "지연 측정 열기"(P2-3c): 합주실을 떠나지 않게 오디오 설정 모달을 열고 지연 측정 절로 스크롤한다
  useEffect(() => {
    // 기다리는 중인 스크롤 프레임. 화면에서 내려가거나 다시 열면 지난 것을 취소한다 — 남겨 두면 내려간 뒤에 스크롤을 부른다
    let frame = 0
    const open = () => {
      setShowAudioSettings(true)
      // 모달은 지연 로딩이라 처음 열 때는 그 절이 몇 프레임 뒤에 생긴다 — 생길 때까지(최대 약 2초) 기다렸다가 스크롤
      let tries = 120
      const scroll = () => {
        frame = 0
        const el = document.getElementById(LATENCY_MEASURE_SECTION_ID)
        if (el) el.scrollIntoView({ block: 'start' })
        else if (--tries > 0) frame = requestAnimationFrame(scroll)
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(scroll)
    }
    window.addEventListener(OPEN_LATENCY_MEASURE_EVENT, open)
    // 합주실 "저장된 장치를 찾을 수 없어 기본 장치로 시작" 알림의 "오디오 설정"(P2-27): 모달만 연다
    const openSettings = () => setShowAudioSettings(true)
    window.addEventListener(OPEN_AUDIO_SETTINGS_EVENT, openSettings)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener(OPEN_LATENCY_MEASURE_EVENT, open)
      window.removeEventListener(OPEN_AUDIO_SETTINGS_EVENT, openSettings)
    }
  }, [])

  const signOutNow = async () => {
    try {
      await signOut()
      navigate('/')
    } catch (error) {
      console.error('Sign out error:', error)
    }
  }

  return (
    <>
      {/* 오디오 설정 창은 머리글 바깥에 그린다(머리글을 숨긴 화면에서도 열린다) */}
      {showAudioSettings && (
        <AudioSettingsModal isModal onClose={() => setShowAudioSettings(false)} />
      )}

      {confirmSignOut && (
        <SignOutConfirm
          onCancel={() => setConfirmSignOut(false)}
          onConfirm={() => {
            setConfirmSignOut(false)
            void signOutNow()
          }}
        />
      )}

      {!hidden && (
        <SiteHeader
          // 서버가 기록한 사진 URL만 (서버만 쓰는 app_metadata, P2-12)
          account={user ? { email: user.email ?? '', photoUrl: profilePhotoOf(user) ?? null } : null}
          plan={<PlanStatus compact />}
          compact={compact}
          nativeApp={isNativeApp()}
          theme={{ preference, onChange: setPreference }}
          onOpenAudioSettings={() => setShowAudioSettings(true)}
          onSignOut={() => (undownloaded > 0 ? setConfirmSignOut(true) : void signOutNow())}
        />
      )}
    </>
  )
}
