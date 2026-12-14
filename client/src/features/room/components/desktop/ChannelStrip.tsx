import type { ReactNode } from 'react'
import { cx } from '../../../../shared/ui/cx'
import styles from './ChannelStrip.module.css'

export interface ChannelStripProps {
  /** 스트립 이름(aria-label) — 예: "서연 채널" */
  label: string
  /** raised = 내 채널·전체처럼 바탕을 한 단계 올린 스트립 */
  tone?: 'plain' | 'raised'
  /** 아바타 자리(없으면 비워 두고 높이만 지킨다) */
  avatar?: ReactNode
  /** 오른쪽 위 모서리(메뉴 버튼) */
  corner?: ReactNode
  name?: ReactNode
  /** 이름 아래 보조 글(악기, "빈자리", "내 귀") */
  sub: ReactNode
  /** 레벨 막대 + 페이더. 없으면 그 높이를 비워 둔다 */
  fader?: ReactNode
  /** 음량 글자(dB) */
  value?: ReactNode
  /** 패닝 자리(글자 + 슬라이더, 내 채널은 마이크 버튼) */
  pan?: ReactNode
  /** 음소거·모니터링 버튼 */
  action?: ReactNode
  /** 맨 아래 한 줄(지연·연결 상태) */
  footer?: ReactNode
}

const TONE = { plain: undefined, raised: styles.raised } satisfies Record<NonNullable<ChannelStripProps['tone']>, string | undefined>

/**
 * 세로 믹서의 채널 스트립 틀. 줄마다 높이가 정해져 있어 내용이 빠진 줄이 있어도 옆 스트립과 가로로 맞는다.
 * 창이 낮아지면 페이더 줄만 줄어든다.
 */
export function ChannelStrip({ label, tone = 'plain', avatar, corner, name, sub, fader, value, pan, action, footer }: ChannelStripProps) {
  return (
    <div className={cx(styles.strip, TONE[tone])} role="group" aria-label={label}>
      <div className={styles.avatar}>{avatar}</div>
      {corner && <div className={styles.corner}>{corner}</div>}
      <div className={styles.name}>{name}</div>
      <div className={styles.sub}>{sub}</div>
      <div className={styles.fader}>{fader}</div>
      <div className={styles.value}>{value}</div>
      <div className={styles.pan}>{pan}</div>
      <div className={styles.action}>{action}</div>
      <div className={styles.footer}>{footer}</div>
    </div>
  )
}
