import { UiButton } from '../../../shared/ui/kit'
import styles from './ScorePager.module.css'

interface ScorePagerProps {
  /** 지금 페이지(0부터) */
  page: number
  totalPages: number
  onPrev: () => void
  onNext: () => void
}

/** 악보 페이지 넘기기: 이전 · "지금 / 전체" · 다음. 스크롤해도 악보 위에 붙어 있다 */
export function ScorePager({ page, totalPages, onPrev, onNext }: ScorePagerProps) {
  return (
    <div className={styles.bar}>
      <div className={styles.pager} role="group" aria-label="악보 페이지">
        <UiButton touch size="sm" disabled={page === 0} onClick={onPrev}>
          이전
        </UiButton>
        <span className={styles.count}>
          {page + 1} / {totalPages}
        </span>
        <UiButton touch size="sm" disabled={page === totalPages - 1} onClick={onNext}>
          다음
        </UiButton>
      </div>
    </div>
  )
}
