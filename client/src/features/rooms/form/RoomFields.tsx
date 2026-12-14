import { useId, type ReactNode, type Ref } from 'react'
import { FormField, FormGroup, Select, Switch, TextArea, TextInput } from '../../../shared/ui/kit'
import { GENRES, MAX_PARTICIPANTS_HINT, MAX_PARTICIPANTS_LABEL, maxParticipantOptionsFor, maxParticipantsOptionLabel } from '../roomModel'
import type { RoomFieldsState } from '../useRoomFields'
import { InstrumentsField } from './InstrumentsField'
import { TagsField } from './TagsField'
import styles from './RoomFields.module.css'

const GENRE_OPTIONS = GENRES.map((g) => ({ value: g, label: g }))

export interface RoomFieldsProps {
  fields: RoomFieldsState
  /** 제목이 잘못됐을 때의 문구 */
  titleError?: string | null
  /** 이 폼에만 있는 칸(공개 여부·비밀번호) — 같은 간격으로 뒤에 붙는다 */
  children?: ReactNode
  /** 잘못된 입력을 찾는 범위(useFocusInvalid) */
  rootRef?: Ref<HTMLDivElement>
}

/** 방의 제목·설명·장르·인원·태그·악기 구성·참여 방식 */
export function RoomFields({ fields, titleError, children, rootRef }: RoomFieldsProps) {
  const { values, set } = fields
  const capacityHintId = useId()

  return (
    <div ref={rootRef} className={styles.fields}>
      <FormField label="방 제목 (필수)" error={titleError}>
        {(control) => (
          <TextInput
            touch
            {...control}
            value={values.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder="예: 주말 재즈 세션"
            maxLength={100}
            required
          />
        )}
      </FormField>

      <FormField label="설명">
        {(control) => (
          <TextArea
            touch
            grow
            {...control}
            value={values.description}
            onChange={(e) => set({ description: e.target.value })}
            rows={3}
            maxLength={500}
            placeholder="어떤 합주를 하고 싶으신가요? (선택사항)"
          />
        )}
      </FormField>

      <div className={styles.row}>
        <FormField label="장르" className={styles.half}>
          {(control) => <Select touch {...control} label="장르" value={values.genre} onChange={(genre) => set({ genre })} options={GENRE_OPTIONS} />}
        </FormField>
        <FormField label={MAX_PARTICIPANTS_LABEL} className={styles.half}>
          {(control) => (
            <Select
              touch
              {...control}
              label={MAX_PARTICIPANTS_LABEL}
              aria-describedby={capacityHintId}
              value={String(values.maxParticipants)}
              onChange={(n) => set({ maxParticipants: Number(n) })}
              options={maxParticipantOptionsFor(values.maxParticipants).map((n) => ({ value: String(n), label: maxParticipantsOptionLabel(n) }))}
            />
          )}
        </FormField>
        {/* 두 칸 아래에 온 폭으로 놓는다 */}
        <p id={capacityHintId} className={styles.capacityHint}>
          {MAX_PARTICIPANTS_HINT}
        </p>
      </div>

      <TagsField fields={fields} />
      <InstrumentsField fields={fields} />

      <FormGroup label="참여 방식">
        <Switch
          touch
          checked={values.freeJoin}
          onChange={(freeJoin) => set({ freeJoin })}
          description={values.freeJoin ? '누구나 바로 연주자로 참여할 수 있습니다' : '방장이 승인해야 연주자로 참여할 수 있습니다'}
        >
          자유 참여
        </Switch>
      </FormGroup>

      {children}
    </div>
  )
}
