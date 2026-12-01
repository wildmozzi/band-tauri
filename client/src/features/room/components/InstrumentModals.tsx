import { Dialog, uiFocusRing } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { instrumentInfo, type InstrumentSlot } from '../roomDetailModel'
import styles from './InstrumentModals.module.css'

/** 악기 하나: 이름과 남은 자리. 고를 수 없으면 꺼진다 */
function InstrumentOption({ name, note, disabled, onPick }: { name: string; note: string; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" className={cx(uiFocusRing, styles.option)} disabled={disabled} onClick={onPick}>
      <span className={styles.name}>{name}</span>
      <span className={styles.note}>{note}</span>
    </button>
  )
}

/** 악기 선택 대화상자 (연주 참여): 자리가 남은 악기만 고를 수 있다 */
export function InstrumentSelectModal({
  slots,
  getInstrumentUsage,
  onSelect,
  onClose,
}: {
  slots: InstrumentSlot[] | undefined
  getInstrumentUsage: (instrumentId: string) => number
  onSelect: (instrumentId: string) => void
  onClose: () => void
}) {
  return (
    <Dialog title="악기 선택" description="연주할 악기를 선택하세요" onClose={onClose} className={styles.grid}>
      {slots?.map((slot) => {
        const available = slot.count - getInstrumentUsage(slot.instrument)
        return (
          <InstrumentOption
            key={slot.instrument}
            name={instrumentInfo(slot.instrument).name}
            note={available > 0 ? `${available}/${slot.count} 자리` : '자리 없음'}
            disabled={available <= 0}
            onPick={() => onSelect(slot.instrument)}
          />
        )
      })}
    </Dialog>
  )
}

/** 악기 변경 요청 대화상자 (방장이 아닌 연주자): 고르면 방장에게 요청을 보내고 닫힌다 */
export function InstrumentChangeModal({
  slots,
  myInstrument,
  getInstrumentUsage,
  onRequest,
  onClose,
}: {
  slots: InstrumentSlot[] | undefined
  myInstrument: string | null
  getInstrumentUsage: (instrumentId: string) => number
  onRequest: (instrumentId: string) => void
  onClose: () => void
}) {
  return (
    <Dialog
      title="악기 변경 요청"
      description={`현재 악기: ${instrumentInfo(myInstrument || '').name} · 바꿀 악기를 선택하세요 (방장의 승인이 필요합니다)`}
      onClose={onClose}
      className={styles.grid}
    >
      {slots?.map((slot) => {
        const current = slot.instrument === myInstrument
        const available = slot.count - getInstrumentUsage(slot.instrument)
        return (
          <InstrumentOption
            key={slot.instrument}
            name={instrumentInfo(slot.instrument).name}
            note={current ? '현재 악기' : available > 0 ? `${available}/${slot.count} 자리` : '자리 없음'}
            disabled={current || available <= 0}
            onPick={() => {
              onRequest(slot.instrument)
              onClose()
            }}
          />
        )
      })}
    </Dialog>
  )
}
