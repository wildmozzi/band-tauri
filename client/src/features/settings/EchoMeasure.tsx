/**
 * 합주실 연주자 채널의 "에코 측정"(P1-1, 설계 4절 `engine_set_echo_mode`·`engine_measure_echo_peer`).
 *
 * - 측정하는 쪽(EchoMeasureDialog): 채널 메뉴 → 대화상자 → 상대에게 에코 요청(Ping) → 상대가 허용하면 클릭으로 네트워크 포함 왕복을 잰다.
 * - 에코하는 쪽(EchoConsent): 상대가 요청하면(`PeerStats.echoRequested`) 허용/거절 안내가 뜬다. 허용하면 측정 동안 상대에게
 *   내 소리 대신 상대 소리가 그대로 되돌아간다. 상대가 측정을 끝내면 엔진이 스스로 멈춘다.
 * 양쪽이 모두 UI에서 확인해야만 에코가 켜진다.
 */
import { useState } from 'react'
import {
  engineCancelMeasure,
  engineErrorMessage,
  engineMeasureEchoPeer,
  engineSetEchoMode,
  type EchoReport,
  type PeerStats,
} from '../../native/engineApi'
import { copyText, downloadText, echoRows, echoText, VERDICT_LABEL } from '../../native/measureFormat'
import { Modal } from '../../shared/ui'
import { Notice, UiButton } from '../../shared/ui/kit'
import './LatencyMeasure.css'

interface EchoPeerProps {
  peerId: string
  peerName: string
  stats: PeerStats | undefined
}

const WAIT_MS = 30_000

/** 에코하는 쪽: 상대의 에코 측정 요청에 답하는 안내 줄(허용/거절)과 응답 중 표시. 요청이 없으면 아무것도 그리지 않는다 */
export function EchoConsent({ peerId, peerName, stats }: EchoPeerProps) {
  const [dismissed, setDismissed] = useState(false)
  const [consentError, setConsentError] = useState<string | null>(null)

  const requested = stats?.echoRequested ?? false
  // 요청이 끝나면 다음 요청을 다시 묻는다
  if (!requested && dismissed) setDismissed(false)

  const accept = async () => {
    setConsentError(null)
    try {
      await engineSetEchoMode(peerId, true)
    } catch (err) {
      setConsentError(engineErrorMessage(err))
    }
  }

  const stopEcho = async () => {
    try {
      await engineSetEchoMode(peerId, false)
    } catch (err) {
      setConsentError(engineErrorMessage(err))
    }
  }

  if (stats?.echoActive) {
    return (
      <Notice role="status" actions={<UiButton size="sm" onClick={() => void stopEcho()}>중지</UiButton>}>
        {peerName}님의 에코 측정에 응답 중(측정이 끝나면 자동으로 멈춥니다)
        {consentError && <> — {consentError}</>}
      </Notice>
    )
  }
  if (!requested || dismissed) return null
  return (
    <Notice
      tone="warn"
      role="alert"
      actions={
        <>
          <UiButton size="sm" variant="primary" onClick={() => void accept()}>
            허용
          </UiButton>
          <UiButton size="sm" onClick={() => setDismissed(true)}>
            거절
          </UiButton>
        </>
      }
    >
      <b>{peerName}</b>님이 에코 측정을 요청했습니다. 허용하면 측정 동안 {peerName}님에게 내 소리 대신 {peerName}님의 소리가 되돌아갑니다.
      {consentError && <> — {consentError}</>}
    </Notice>
  )
}

/** 측정하는 쪽: 에코 측정 대화상자. 열려 있는 동안만 그린다(닫으면 진행 중인 측정을 취소한다) */
export function EchoMeasureDialog({ peerId, peerName, stats, onClose }: EchoPeerProps & { onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<EchoReport | null>(null)
  const [measuredAt, setMeasuredAt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const run = async () => {
    setBusy(true)
    setError(null)
    setReport(null)
    setCopied(false)
    try {
      const r = await engineMeasureEchoPeer(peerId, 8, WAIT_MS)
      setMeasuredAt(new Date().toISOString())
      setReport(r)
    } catch (err) {
      setError(engineErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    if (busy) void engineCancelMeasure()
    onClose()
  }

  const text = report ? echoText(report, { at: measuredAt, peerName }) : ''
  const connected = stats?.state === 'connected'

  return (
    // 공용 Modal(포커스 트랩·Esc·포커스 복귀). 닫기 버튼은 본문에 있어 머리글 ×는 두지 않는다
    <Modal
      className="echo-modal-backdrop"
      title={<>에코 측정 — {peerName}</>}
      onClose={close}
      closeButton={false}
      classNames={{ backdrop: 'echo-modal-dismiss', content: 'echo-modal', header: 'echo-modal-header', body: 'echo-modal-body' }}
    >
      <p>
        {peerName}님의 앱이 내 소리를 그대로 되돌려 보내고, 나는 클릭 8개를 보내 돌아온 시각으로 <b>네트워크 포함 왕복</b>을 잽니다.
        상대 화면에 허용 버튼이 뜨며, 상대가 허용해야 시작됩니다(최대 30초 대기). 측정 동안 {peerName}님에게는 내 소리 대신 클릭이 가고,
        나는 되돌아온 클릭을 듣습니다. 다른 연주자에게는 평소대로 내 소리가 갑니다.
      </p>
      <div className="measure-controls">
        <button className="btn-primary" onClick={() => void run()} disabled={busy || !connected}>
          {busy ? (stats?.peerEchoing ? '측정 중…' : '상대 확인 대기 중…') : '측정 시작'}
        </button>
        {busy && <button className="btn-secondary" onClick={() => void engineCancelMeasure()}>취소</button>}
        <button className="btn-secondary" onClick={close}>닫기</button>
      </div>
      {error && <p className="measure-error">{error}</p>}
      {report && (
        <div className={`measure-result verdict-${report.verdict}`}>
          <p className="measure-message"><b>{VERDICT_LABEL[report.verdict]}</b> — {report.message}</p>
          <table className="measure-table">
            <tbody>
              {echoRows(report).map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td>
                    {row.value}
                    {row.hint && <small>{row.hint}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="measure-actions">
            <button className="btn-secondary" onClick={() => void copyText(text).then(setCopied)}>{copied ? '복사됨' : '결과 복사'}</button>
            <button className="btn-secondary" onClick={() => downloadText(`echo-${measuredAt.slice(0, 19).replace(/[:T]/g, '-')}.txt`, text)}>텍스트로 저장</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
