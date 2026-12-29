import { cx } from '../cx'
import styles from './UiButton.module.css'

const TONE = { amber: undefined, rec: styles.ledRec } satisfies Record<'amber' | 'rec', string | undefined>

/**
 * 단추 안의 작은 표시등(UiButton의 icon 자리에 넣는다). 장식이다 — 상태는 단추의 aria-pressed·글자가 알린다.
 * lit을 주지 않으면 단추가 눌렸을 때(aria-pressed) 켜진다. 늘 켜 두려면(녹음 단추의 빨간 등) lit
 */
export function KeyLed({ tone = 'amber', lit }: { tone?: 'amber' | 'rec'; lit?: boolean }) {
  return <span className={cx(styles.led, TONE[tone])} data-part="led" data-lit={lit ? '' : undefined} aria-hidden="true" />
}
