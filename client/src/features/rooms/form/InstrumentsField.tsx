import { FormGroup, Select, UiButton } from '../../../shared/ui/kit'
import { MAX_SLOT_COUNT, findInstrument } from '../roomModel'
import type { RoomFieldsState } from '../useRoomFields'
import styles from './InstrumentsField.module.css'

/** 아직 넣지 않은 악기를 고르는 목록의 첫 줄(아무것도 고르지 않은 상태) */
const ADD_NONE = ''

/** 악기 구성: 악기마다 자리 수, 빼기, 아직 없는 악기 더하기 */
export function InstrumentsField({ fields }: { fields: RoomFieldsState }) {
  return (
    <FormGroup label="악기 구성" hint={`악기마다 연주할 수 있는 인원을 정하세요 (모두 ${fields.totalSlots}자리)`}>
      <ul className={styles.slots}>
        {fields.values.instrumentSlots.map(({ instrument, count }) => {
          const name = findInstrument(instrument)?.name || instrument
          return (
            <li key={instrument} className={styles.slot}>
              <span className={styles.name}>{name}</span>
              <UiButton touch size="sm" aria-label={`${name} 자리 줄이기`} disabled={count <= 0} onClick={() => fields.setSlotCount(instrument, count - 1)}>
                −
              </UiButton>
              <span className={styles.count} aria-label={`${name} ${count}자리`}>
                {count}
              </span>
              <UiButton touch size="sm" aria-label={`${name} 자리 늘리기`} disabled={count >= MAX_SLOT_COUNT} onClick={() => fields.setSlotCount(instrument, count + 1)}>
                +
              </UiButton>
              <UiButton touch size="sm" variant="ghost" aria-label={`${name} 빼기`} onClick={() => fields.removeInstrument(instrument)}>
                빼기
              </UiButton>
            </li>
          )
        })}
      </ul>
      {fields.availableToAdd.length > 0 && (
        <Select
          touch
          label="악기 추가"
          value={ADD_NONE}
          onChange={(id) => {
            if (id !== ADD_NONE) fields.addInstrument(id)
          }}
          options={[{ value: ADD_NONE, label: '+ 악기 추가' }, ...fields.availableToAdd.map((inst) => ({ value: inst.id, label: inst.name }))]}
        />
      )}
    </FormGroup>
  )
}
