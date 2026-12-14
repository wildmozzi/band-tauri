import type { PeerState } from '../../../../native/engineApi'
import { pathLabel, peerPathHint } from '../../../../native/relayLogic'
import { cx } from '../../../../shared/ui/cx'
import { DiagnosticsExportButton } from '../../../settings'
import { pickMetronomeDiag } from '../../state/engineStatsPicks'
import { useRoomEngineStats, useRoomPerform, useRoomTelemetry } from '../../state/roomHooks'
import { metronomeSyncView } from '../metronomeSyncView'
import { engineDiagLines } from './engineDiagLines'
import { PEER_STATE_LABEL, formatMs, peerStatsTitle } from './engineText'
import styles from './EngineDiagnostics.module.css'

/**
 * 화면 아래 상태 줄의 "자세히"에 뜨는 엔진 진단. 실장비 테스트에서 개발자 도구 없이 읽는다(TEST-SESSION 3.2·3.5·4.2):
 * 엔진·네트워크 줄, 메트로놈 동기 줄, 연주자별 연결 줄(이상은 연주 중에만 값이 있다), 진단 내보내기(P2-5 — 연주 중이 아니어도 된다).
 */
export function EngineDiagnostics({ peers, isHost }: { peers: { peerId: string; name: string }[]; isHost: boolean }) {
  const { engineStats, peerEngineStats, firstAudio } = useRoomTelemetry('engineStats', 'peerEngineStats', 'firstAudio')
  const { isPerforming, relayError } = useRoomPerform()
  // 메트로놈 동기 진단(TEST-SESSION 3.5절 5번): 동기 여부·시계 RTT·기울기, 늦은·뺀·옮긴 클릭
  const metronome = metronomeSyncView(useRoomEngineStats(pickMetronomeDiag), isHost)

  return (
    <div className={styles.diagnostics}>
      {engineStats ? (
        <ul className={styles.lines} aria-label="엔진">
          {engineDiagLines(engineStats, firstAudio).map((line) => (
            <li key={line.text} className={cx(line.warn && styles.warn)} title={line.title} data-warn={line.warn || undefined}>
              {line.text}
            </li>
          ))}
          {metronome && (
            <li className={cx(metronome.warn && styles.warn)} title={metronome.title} data-testid="metronome-sync" data-warn={metronome.warn || undefined}>
              {metronome.text}
            </li>
          )}
        </ul>
      ) : (
        <p className={styles.empty}>{isPerforming ? '엔진 상태 확인 중' : '연주 중이 아니라 엔진 통계가 없습니다. 진단 자료는 지금도 내보낼 수 있습니다.'}</p>
      )}

      {/* 연주자별 연결은 내 엔진이 그 연주자와 잇는 것이라 연주 중에만 뜻이 있다(관람 중에는 방송 믹스 하나만 받는다) */}
      {isPerforming && peers.length > 0 && (
        <ul className={styles.lines} aria-label="연주자 연결">
          {peers.map(({ peerId, name }) => {
            const ps = peerEngineStats[peerId]
            const state: PeerState = ps?.state ?? 'connecting'
            const hint = peerPathHint(state, ps?.path, engineStats?.relay, relayError)
            const warn = state === 'failed' || (ps?.path === 'relay' && engineStats?.relay?.overBudget === true)
            return (
              <li key={peerId} className={cx(warn && styles.warn)} title={ps ? peerStatsTitle(ps, engineStats?.txFrameMs) : undefined} data-warn={warn || undefined}>
                <strong>{name}</strong> {PEER_STATE_LABEL[state]}
                {ps && state !== 'failed' && (
                  <>
                    {' · '}RTT {formatMs(ps.rttMs)} · 지터 {formatMs(ps.jitterMs, 1)} · 버퍼 {formatMs(ps.bufferMs)} · 손실 {ps.lossPct.toFixed(1)}% ·{' '}
                    {pathLabel(ps.path) ?? '경로 탐색 중'}
                  </>
                )}
                {!ps && ' · 연결 정보 교환 중'}
                {hint && ` (${hint})`}
              </li>
            )
          })}
        </ul>
      )}

      <DiagnosticsExportButton />
    </div>
  )
}
