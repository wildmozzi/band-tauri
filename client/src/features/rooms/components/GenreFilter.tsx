import { ScrollRow, UiButton } from '../../../shared/ui/kit/core'
import { ROOM_FILTERS } from '../roomFilters'
import styles from './GenreFilter.module.css'

/** 장르 고르기: 하나만 눌린 토글 버튼 묶음. 좁은 화면에서는 한 줄로 두고 옆으로 민다(가려진 쪽 가장자리를 흐린다) */
export function GenreFilter({ value, onChange }: { value: string; onChange: (filterId: string) => void }) {
  return (
    <ScrollRow className={styles.filters} current={value} role="group" aria-label="장르">
      {ROOM_FILTERS.map((filter) => (
        <UiButton key={filter.id} touch size="sm" variant="ghost" className={styles.filter} pressed={value === filter.id} onClick={() => onChange(filter.id)}>
          {filter.label}
        </UiButton>
      ))}
    </ScrollRow>
  )
}
