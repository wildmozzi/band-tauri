// 엔진·피어 통계를 글로 옮기는 순수 함수(연주 중인 데스크톱 앱 화면만 쓴다): 피어 상태 이름, ms·CPU 표시, 피어 통계 도움말.
import type { CpuStats, PeerState, PeerStats } from '../../../../native/engineApi'
import { formatTxCodec, lossShapeLines, txCodecReasonText } from '../../../../native/peerDiagFormat'
import { RELAY_PATH_HINT, pathLabel } from '../../../../native/relayLogic'

/** 엔진 피어 연결 상태 이름 */
export const PEER_STATE_LABEL: Record<PeerState, string> = {
  connecting: '연결 중',
  connected: '연결됨',
  reconnecting: '재연결 중',
  failed: '연결 실패',
}

export function formatMs(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--'
  return `${v.toFixed(digits)}ms`
}

/** 진단 한 줄: "CPU 워커 3.1% · 콜백 0.8% (p99 42µs)". 첫 창 전·옛 엔진이면 null */
export function formatCpu(cpu: CpuStats | null | undefined): string | null {
  if (!cpu || !(cpu.windowMs > 0)) return null
  const worker = cpu.workerPct == null ? '--' : `${cpu.workerPct.toFixed(1)}%`
  const cb = cpu.callbacks > 0 ? ` (p99 ${Math.round(cpu.callbackP99Us)}µs)` : ''
  return `CPU 워커 ${worker} · 콜백 ${cpu.callbackLoadPct.toFixed(1)}%${cb}`
}

/** 진단 툴팁: 콜백 분위수와 장치 주기 대비 비율 */
export function cpuTitle(cpu: CpuStats): string {
  return [
    `워커 스레드 CPU: ${cpu.workerPct == null ? '측정 불가' : `${cpu.workerPct.toFixed(2)}%`} (코어 1개 = 100%)`,
    '  ※ 오디오 워커 스레드만입니다. 앱 전체 CPU가 아닙니다(작업 관리자 참고).',
    `오디오 콜백 사용률: ${cpu.callbackLoadPct.toFixed(2)}% (입력+출력 실행시간 / 창)`,
    `출력 콜백 p50/p99/최대: ${Math.round(cpu.callbackP50Us)}/${Math.round(cpu.callbackP99Us)}/${Math.round(cpu.callbackMaxUs)}µs`,
    `p99 / 장치 주기: ${cpu.callbackP99PeriodPct.toFixed(1)}%`,
    `입력 콜백 최대: ${Math.round(cpu.inputCallbackMaxUs)}µs`,
    `창: ${(cpu.windowMs / 1000).toFixed(1)}초, 콜백 ${cpu.callbacks}회`,
    // P2-17c: 워커 수면 overshoot와 은닉 마감 여유(옛 엔진은 필드 없음 → 줄 없음)
    ...(cpu.workerWakeP99Us != null
      ? [
          `워커 기상 지연(수면 초과) p50/p99/최대: ${Math.round(cpu.workerWakeP50Us ?? 0)}/${Math.round(cpu.workerWakeP99Us)}/${Math.round(cpu.workerWakeMaxUs ?? 0)}µs` +
            (cpu.deadlineGuardUs ? ` · 은닉 마감 여유 ${(cpu.deadlineGuardUs / 1000).toFixed(1)}ms` : ''),
        ]
      : []),
    // P2-17g: 마감 근처 기다림 비율(옛 엔진은 필드 없음 → 줄 없음)
    ...(cpu.workerSpinPct != null
      ? [`워커 마감 근처 기다림: 짧은 수면 ${(cpu.workerFineNapPct ?? 0).toFixed(1)}% · 돌기 ${cpu.workerSpinPct.toFixed(2)}%`]
      : []),
  ].join('\n')
}

/**
 * 상대가 보고한 내 소리의 수신 품질과 자동 코덱 전환(P1-4e). 옛 엔진(필드 없음)이면 빈 배열. 전환 이유는 엔진이 `txCodec`을 주면
 * "내 송신" 줄(`formatTxCodec`)에 합쳐 나오므로 여기서는 `txCodec`이 없는 엔진에서만 따로 적는다(#250 L3 — "내 송신" 줄이 둘이 되지 않게)
 */
export function peerCodecLines(ps: PeerStats): string[] {
  const lines: string[] = []
  if (ps.remoteLossPct != null) {
    const conceal = ps.remoteConcealPct != null ? ` · 은닉 ${ps.remoteConcealPct.toFixed(1)}%` : ''
    lines.push(`상대 수신 손실: ${ps.remoteLossPct.toFixed(1)}%${conceal}`)
  }
  const reason = ps.txCodec === undefined ? txCodecReasonText(ps.txCodecReason) : null
  if (reason) lines.push(`내 송신: Opus 자동 전환 (${reason})`)
  return lines
}

/** 피어 통계 툴팁. `txFrameMs`(EngineStats.txFrameMs)가 있으면 내 송신 코덱 줄에 프레임을 붙인다 */
export function peerStatsTitle(ps: PeerStats, txFrameMs?: number | null): string {
  const tx = formatTxCodec(ps, txFrameMs)
  return [
    `상태: ${PEER_STATE_LABEL[ps.state] ?? ps.state}`,
    `경로: ${pathLabel(ps.path) ?? '-'}${ps.path === 'relay' ? ` (${RELAY_PATH_HINT})` : ''}`,
    ...(tx ? [tx] : []),
    `RTT: ${formatMs(ps.rttMs)}`,
    `지터: ${formatMs(ps.jitterMs, 1)}`,
    `버퍼: ${formatMs(ps.bufferMs)}`,
    `손실: ${ps.lossPct.toFixed(1)}%`,
    `늦은 패킷: ${ps.late} · 은닉: ${ps.concealed}`,
    ...peerCodecLines(ps),
    ...lossShapeLines(ps.lossShape),
  ].join('\n')
}
