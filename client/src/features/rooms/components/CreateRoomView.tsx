import { useRef, type FormEvent } from 'react'
import { FormField, FormGroup, Notice, Panel, Switch, TextInput, UiButton, uiText, useFocusInvalid } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { RoomFields, VisibilityField } from '../form'
import { ROOM_PASSWORD_MAX } from '../roomAccess'
import type { CreateRoomForm } from '../useCreateRoomForm'
import styles from './CreateRoomView.module.css'

/** 방 만들기 화면의 모양. 그리기만 한다 — 입력 상태와 제출은 useCreateRoomForm */
export function CreateRoomView({ form }: { form: CreateRoomForm }) {
  const { problem, usePassword, loading, error } = form
  const formRef = useRef<HTMLFormElement>(null)
  useFocusInvalid(formRef, form.invalidAttempts)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void form.submit()
  }

  return (
    <div className={cx(uiText, styles.page)}>
      <header>
        <h1 className={styles.title}>새 합주실 만들기</h1>
        <p className={styles.sub}>친구들과 함께 음악을 만들어보세요</p>
      </header>

      {/* 브라우저의 검사 말풍선 대신 칸 아래에 이유를 보인다(noValidate) */}
      <form ref={formRef} className={styles.form} noValidate onSubmit={submit}>
        <Panel>
          <RoomFields fields={form.fields} titleError={problem?.field === 'title' ? problem.message : null}>
            <VisibilityField isPrivate={form.isPrivate} onChange={form.setIsPrivate} />
            <FormGroup label="비밀번호">
              <Switch
                touch
                checked={usePassword}
                onChange={form.setUsePassword}
                description={usePassword ? '입장할 때 비밀번호를 물어봅니다 (방장은 제외)' : '링크를 아는 누구나 입장할 수 있습니다'}
              >
                비밀번호 사용
              </Switch>
            </FormGroup>
            {usePassword && (
              <FormField label="합주실 비밀번호" error={problem?.field === 'password' ? problem.message : null}>
                {(control) => (
                  <TextInput
                    touch
                    {...control}
                    type="password"
                    autoComplete="new-password"
                    placeholder="6~64자"
                    value={form.password}
                    onChange={(e) => form.setPassword(e.target.value)}
                    maxLength={ROOM_PASSWORD_MAX}
                  />
                )}
              </FormField>
            )}
          </RoomFields>
        </Panel>

        {error && (
          <Notice tone="bad" role="alert" className={styles.error}>
            {error}
          </Notice>
        )}

        <div className={styles.actions}>
          <UiButton touch onClick={form.cancel} disabled={loading}>
            취소
          </UiButton>
          <UiButton touch type="submit" variant="primary" disabled={loading}>
            {loading ? '생성 중...' : '합주실 만들기'}
          </UiButton>
        </div>
      </form>
    </div>
  )
}
