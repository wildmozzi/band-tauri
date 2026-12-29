/**
 * 합주실 연주자 채널의 "에코 측정"(P1-1, 설계 4절 `engine_set_echo_mode`·`engine_measure_echo_peer`).
 *
 * - 측정하는 쪽(EchoMeasureDialog): 채널 메뉴 → 대화상자 → 상대에게 에코 요청(Ping) → 상대가 허용하면 클릭으로 네트워크 포함 왕복을 잰다.
 * - 에코하는 쪽(EchoConsent): 상대가 요청하면(`PeerStats.echoRequested`) 허용/거절 안내가 뜬다. 허용하면 측정 동안 상대에게
 *   내 소리 대신 상대 소리가 그대로 되돌아간다. 상대가 측정을 끝내면 엔진이 스스로 멈춘다.
 * 양쪽이 모두 UI에서 확인해야만 에코가 켜진다. 엔진과 말하는 흐름은 hooks/useEchoMeasure.
 */
import type { PeerStats } from '../../native/engineApi'
import { Notice, UiButton } from '../../shared/ui/kit'
import { EchoMeasureView } from './components/EchoMeasureView'
import { useEchoConsent, useEchoMeasure } from './hooks/useEchoMeasure'

interface EchoPeerProps {
  peerId: string
  peerName: string
}

/** 에코하는 쪽: 상대의 에코 측정 요청에 답하는 안내 줄(허용/거절)과 응답 중 표시. 요청이 없으면 아무것도 그리지 않는다 */
export function EchoConsent({ peerId, peerName, stats }: EchoPeerProps & { /** 그 연주자의 엔진 통계에서 쓰는 칸만 */ stats: Pick<PeerStats, 'echoRequested' | 'echoActive'> | undefined }) {
  const requested = stats?.echoRequested ?? false
  const consent = useEchoConsent(peerId, requested)

  if (stats?.echoActive) {
    return (
      <Notice
        role="status"
        actions={
          <UiButton size="sm" onClick={consent.stop}>
            중지
          </UiButton>
        }
      >
        {peerName}님의 에코 측정에 응답 중(측정이 끝나면 자동으로 멈춥니다)
        {consent.error && <> — {consent.error}</>}
      </Notice>
    )
  }
  if (!requested || consent.dismissed) return null
  return (
    <Notice
      tone="warn"
      role="alert"
      actions={
        <>
          <UiButton size="sm" variant="primary" onClick={consent.accept}>
            허용
          </UiButton>
          <UiButton size="sm" onClick={consent.dismiss}>
            거절
          </UiButton>
        </>
      }
    >
      <b>{peerName}</b>님이 에코 측정을 요청했습니다. 허용하면 측정 동안 {peerName}님에게 내 소리 대신 {peerName}님의 소리가 되돌아갑니다.
      {consent.error && <> — {consent.error}</>}
    </Notice>
  )
}

/** 측정하는 쪽: 에코 측정 대화상자. 열려 있는 동안만 그린다(닫으면 진행 중인 측정을 취소한다) */
export function EchoMeasureDialog({
  peerId,
  peerName,
  stats,
  onClose,
}: EchoPeerProps & { /** 그 연주자의 엔진 통계에서 쓰는 칸만 */ stats: Pick<PeerStats, 'state' | 'peerEchoing'> | undefined; onClose: () => void }) {
  const measure = useEchoMeasure(peerId, peerName)
  const close = () => {
    if (measure.busy) measure.cancel()
    onClose()
  }
  return <EchoMeasureView peerName={peerName} connected={stats?.state === 'connected'} peerEchoing={stats?.peerEchoing ?? false} measure={measure} onClose={close} />
}
