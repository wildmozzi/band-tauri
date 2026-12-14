// 엔진 진단 줄의 글(순수 함수). engineDiagFormat은 여기서만 값으로 import한다 — 첫 화면 모듈이 import하면 그 문구가 웹 첫 묶음에 실린다(nativeSplit.test)
import type { EngineStats } from '../../../../native/engineApi'
import {
  formatBackend,
  formatQos,
  formatRelay,
  formatSendQueue,
  formatThreadPriority,
  qosTitle,
  relayTitle,
  relayWarn,
  sendQueueTitle,
  sendQueueWarn,
  threadPriorityFailed,
  threadPriorityTitle,
} from '../../../../native/engineDiagFormat'
import { FIRST_AUDIO_TITLE, firstAudioOverGoal, formatFirstAudio, type FirstAudioSummary } from '../../../../native/firstAudio'
import { cpuTitle, formatCpu, formatMs } from './engineText'

export interface DiagLine {
  text: string
  /** 마우스 도움말(엔진 필드 이름·자세한 값) */
  title?: string
  warn: boolean
}

function lineOf(text: string | null, title?: string, warn = false): DiagLine | null {
  return text ? { text, title, warn } : null
}

/**
 * 엔진 진단 줄(P1-12b): 샘플레이트·버퍼, 오디오 백엔드, 스레드 우선순위(MMCSS), QoS 마킹, 송신 큐 p99, 릴레이 상태·RTT,
 * 연주 시작 → 첫 피어 소리(P1-20), 처리 지연·xrun, CPU(P1-10). 값이 없는 줄(옛 엔진·네트워크 미시작·송신 없음·릴레이 미설정·피어 없음)은 뺀다
 */
export function engineDiagLines(stats: EngineStats, firstAudio: FirstAudioSummary | null): DiagLine[] {
  const lines = [
    lineOf(`${stats.sampleRate / 1000}kHz · 버퍼 ${stats.deviceBuffer}`),
    lineOf(formatBackend(stats.backend)),
    stats.threadPriority ? lineOf(formatThreadPriority(stats.threadPriority), threadPriorityTitle(stats.threadPriority), threadPriorityFailed(stats.threadPriority)) : null,
    stats.qos ? lineOf(formatQos(stats.qos), qosTitle(stats.qos)) : null,
    stats.sendQueue ? lineOf(formatSendQueue(stats.sendQueue), sendQueueTitle(stats.sendQueue), sendQueueWarn(stats.sendQueue)) : null,
    stats.relay ? lineOf(formatRelay(stats.relay), relayTitle(stats.relay), relayWarn(stats.relay)) : null,
    lineOf(formatFirstAudio(firstAudio), FIRST_AUDIO_TITLE, firstAudioOverGoal(firstAudio)),
    lineOf(
      `처리 지연 ${formatMs(stats.estLatencyMs, 1)} · xrun ${stats.xruns}`,
      '로컬 처리 지연 = 입력 버퍼 + 프레임 + 출력 버퍼 (네트워크 제외)',
      stats.xruns > 0,
    ),
    stats.cpu ? lineOf(formatCpu(stats.cpu), cpuTitle(stats.cpu)) : null,
  ]
  return lines.filter((l): l is DiagLine => l !== null)
}
