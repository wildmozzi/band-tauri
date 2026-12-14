import type { KeyboardEvent } from 'react'
import { FormGroup, TextInput, UiButton } from '../../../shared/ui/kit'
import { COMMON_TAGS } from '../roomModel'
import type { RoomFieldsState } from '../useRoomFields'
import styles from './TagsField.module.css'

/** 태그: 자주 쓰는 태그 고르기, 직접 쓰기, 고른 태그 빼기 */
export function TagsField({ fields }: { fields: RoomFieldsState }) {
  const { tags } = fields.values

  // Enter는 태그만 더한다 — 이 칸에서 폼 전체가 제출되지 않게 막는다. 한글을 조합하는 중의 Enter는 조합을 끝내는 것이라 더하지 않는다
  const addOnEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (!e.nativeEvent.isComposing) fields.addCustomTag()
  }

  return (
    <FormGroup label="태그">
      <div className={styles.chips}>
        {COMMON_TAGS.map((tag) => (
          <UiButton touch key={tag} size="sm" pressed={tags.includes(tag)} onClick={() => fields.toggleTag(tag)}>
            {tag}
          </UiButton>
        ))}
      </div>
      <div className={styles.custom}>
        <TextInput
          touch
          aria-label="직접 쓴 태그"
          placeholder="태그 직접 쓰기"
          value={fields.customTag}
          onChange={(e) => fields.setCustomTag(e.target.value)}
          onKeyDown={addOnEnter}
          maxLength={20}
        />
        <UiButton touch onClick={fields.addCustomTag}>
          추가
        </UiButton>
      </div>
      {tags.length > 0 && (
        <ul className={styles.chips} aria-label="고른 태그">
          {tags.map((tag) => (
            <li key={tag} className={styles.picked}>
              {tag}
              <UiButton touch size="xs" variant="ghost" aria-label={`${tag} 태그 빼기`} onClick={() => fields.toggleTag(tag)}>
                빼기
              </UiButton>
            </li>
          ))}
        </ul>
      )}
    </FormGroup>
  )
}
