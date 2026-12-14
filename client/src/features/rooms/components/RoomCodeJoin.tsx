import { useId, useState, type FormEvent } from 'react'
import { Icon, TextInput, UiButton } from '../../../shared/ui/kit/core'
import { parseRoomCode } from '../roomAccess'
import styles from './RoomCodeJoin.module.css'

/** 방 코드나 초대 링크로 들어가기(비공개 방은 목록에 없다). 알아볼 수 있는 값이면 그 방 id로 onJoin을 부른다 */
export function RoomCodeJoin({ onJoin }: { onJoin: (roomId: string) => void }) {
  const [code, setCode] = useState('')
  const [invalid, setInvalid] = useState(false)
  const errorId = useId()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const roomId = parseRoomCode(code)
    if (!roomId) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    setCode('')
    onJoin(roomId)
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.fields}>
        <TextInput
          touch
          className={styles.input}
          aria-label="방 코드 또는 초대 링크"
          placeholder="방 코드 또는 초대 링크로 입장"
          value={code}
          invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => {
            setCode(e.target.value)
            setInvalid(false)
          }}
        />
        <UiButton touch type="submit" icon={<Icon name="link" />} disabled={!code.trim()}>
          입장
        </UiButton>
      </div>
      {invalid && (
        <p id={errorId} className={styles.error} role="alert">
          방 코드나 초대 링크를 확인해주세요.
        </p>
      )}
    </form>
  )
}
