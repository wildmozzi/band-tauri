import { useId } from 'react'
import { Link } from 'react-router-dom'
import { Panel, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import styles from './TrendingTags.module.css'

interface TrendingTagsProps {
  tags: { tag: string; count: number }[]
  /** 조회 실패(받은 목록 없음) — "태그가 없습니다" 대신 오류 문구 */
  loadError: boolean
  /** 태그가 하나도 없을 때의 문구 */
  emptyText: string
  /**
   * 목록 화면: 태그를 누르면 그 태그로 거른다(selectedTag가 눌린 모양). 글 상세: 없으면 태그가 목록 화면으로 가는 링크다.
   */
  onTagClick?: (tag: string) => void
  selectedTag?: string | null
}

/** 많이 쓰인 태그(옆 칸). 태그 이름 뒤에 글 수 */
export function TrendingTags({ tags, loadError, emptyText, onTagClick, selectedTag = null }: TrendingTagsProps) {
  const titleId = useId()
  return (
    <Panel as="section" padding="sm" className={styles.card} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.title}>
        트렌딩 태그
      </h2>
      {loadError && tags.length === 0 ? (
        <p className={styles.empty}>태그를 불러오지 못했습니다.</p>
      ) : tags.length === 0 ? (
        <p className={styles.empty}>{emptyText}</p>
      ) : (
        <ul className={styles.tags}>
          {tags.map(({ tag, count }) => {
            const label = (
              <>
                <span className={styles.tagText}>#{tag}</span> <span className={styles.count}>{count}</span>
              </>
            )
            return (
              <li key={tag} className={styles.tagItem}>
                {onTagClick ? (
                  <UiButton touch size="sm" className={styles.tag} title={`#${tag}`} pressed={selectedTag === tag} onClick={() => onTagClick(tag)}>
                    {label}
                  </UiButton>
                ) : (
                  <Link to="/community" className={cx(uiButtonClass({ size: 'sm', touch: true }), styles.tag)} title={`#${tag}`}>
                    {label}
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}
