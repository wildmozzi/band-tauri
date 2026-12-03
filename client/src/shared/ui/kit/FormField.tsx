import { useId, type ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './FormField.module.css'

/** 입력 하나에 그대로 펼쳐 넣는 속성: 이름(label)·도움말·오류 글과 이어진다 */
export interface FieldControlProps {
  id: string
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
}

/** stack = 이름 아래에 입력(폼), row = 이름 옆에 입력(설정 줄 — 폭 480px 이하에서는 stack처럼 쌓인다) */
type FieldLayout = 'stack' | 'row'

const LAYOUT = { stack: undefined, row: styles.row } satisfies Record<FieldLayout, string | undefined>

/** 이름 아래(옆)에 놓이는 것들. row는 이름 옆 칸 하나에 묶고, stack은 이름과 같은 단에 그대로 쌓는다 */
function Controls({ layout, children }: { layout: FieldLayout; children: ReactNode }) {
  return layout === 'row' ? <div className={styles.content}>{children}</div> : <>{children}</>
}

export interface FormFieldProps {
  label: ReactNode
  /** 입력 아래 도움말 */
  hint?: ReactNode
  /** 잘못된 값의 이유. 있으면 입력이 잘못됨으로 표시되고, 나타날 때 바로 읽힌다 */
  error?: string | null
  /** 입력의 id를 정한다(다른 곳에서 가리키는 입력). 없으면 겹치지 않는 id를 만든다 */
  id?: string
  layout?: FieldLayout
  className?: string
  /** 입력을 그린다 — 받은 속성을 입력에 펼친다(<TextInput {...control} />) */
  children: (control: FieldControlProps) => ReactNode
}

/** 이름(label) · 입력 하나 · 오류 · 도움말 한 묶음. 조작이 여럿이면 FormGroup */
export function FormField({ label, hint, error, id: fixedId, layout = 'stack', className, children }: FormFieldProps) {
  const generatedId = useId()
  const id = fixedId ?? generatedId
  const hintId = `${id}hint`
  const errorId = `${id}error`
  const describedBy = [error && errorId, hint != null && hintId].filter(Boolean).join(' ')
  return (
    <div className={cx(base.text, styles.field, LAYOUT[layout], className)}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <Controls layout={layout}>
        {children({ id, 'aria-describedby': describedBy || undefined, 'aria-invalid': error ? true : undefined })}
        {error && (
          <p id={errorId} className={styles.error} role="alert">
            {error}
          </p>
        )}
        {hint != null && (
          <p id={hintId} className={styles.hint}>
            {hint}
          </p>
        )}
      </Controls>
    </div>
  )
}

export interface FormGroupProps {
  label: ReactNode
  /** 도움말 — 묶음의 설명이 된다. stack은 이름 아래, row는 조작 아래에 놓인다 */
  hint?: ReactNode
  layout?: FieldLayout
  className?: string
  /**
   * 묶을 조작들. 함수로 주면 안의 조작이 스스로 묶음이다(라디오 묶음 등): 바깥은 묶음 역할 없이 모양만 그리고,
   * 이름·설명 id를 그 조작에 넘긴다 — 같은 이름의 묶음이 두 겹이 되지 않는다
   */
  children: ReactNode | ((names: GroupNameProps) => ReactNode)
}

/** FormGroup이 스스로 묶음인 조작에 넘기는 이름·설명 */
export interface GroupNameProps {
  'aria-labelledby': string
  'aria-describedby': string | undefined
}

/** 조작 여럿(고르기 버튼·자리 수·스위치)을 한 이름으로 묶는다(role="group") */
export function FormGroup({ label, hint, layout = 'stack', className, children }: FormGroupProps) {
  const id = useId()
  const labelId = `${id}label`
  const hintId = `${id}hint`
  const describedBy = hint != null ? hintId : undefined
  const controls = typeof children === 'function' ? children({ 'aria-labelledby': labelId, 'aria-describedby': describedBy }) : children
  const hintLine = hint != null && (
    <p id={hintId} className={styles.hint}>
      {hint}
    </p>
  )
  return (
    <div
      className={cx(base.text, styles.field, LAYOUT[layout], className)}
      {...(typeof children === 'function' ? {} : { role: 'group', 'aria-labelledby': labelId, 'aria-describedby': describedBy })}
    >
      <span id={labelId} className={styles.label}>
        {label}
      </span>
      <Controls layout={layout}>
        {layout === 'stack' && hintLine}
        {controls}
        {layout === 'row' && hintLine}
      </Controls>
    </div>
  )
}
