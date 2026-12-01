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

export interface FormFieldProps {
  label: ReactNode
  /** 입력 아래 도움말 */
  hint?: ReactNode
  /** 잘못된 값의 이유. 있으면 입력이 잘못됨으로 표시되고, 나타날 때 바로 읽힌다 */
  error?: string | null
  className?: string
  /** 입력을 그린다 — 받은 속성을 입력에 펼친다(<TextInput {...control} />) */
  children: (control: FieldControlProps) => ReactNode
}

/** 이름(label) · 입력 하나 · 오류 · 도움말 한 묶음. 조작이 여럿이면 FormGroup */
export function FormField({ label, hint, error, className, children }: FormFieldProps) {
  const id = useId()
  const hintId = `${id}hint`
  const errorId = `${id}error`
  const describedBy = [error && errorId, hint != null && hintId].filter(Boolean).join(' ')
  return (
    <div className={cx(base.text, styles.field, className)}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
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
    </div>
  )
}

export interface FormGroupProps {
  label: ReactNode
  /** 이름 아래 도움말 — 묶음의 설명이 된다 */
  hint?: ReactNode
  className?: string
  children: ReactNode
}

/** 조작 여럿(고르기 버튼·자리 수·스위치)을 한 이름으로 묶는다(role="group") */
export function FormGroup({ label, hint, className, children }: FormGroupProps) {
  const id = useId()
  const labelId = `${id}label`
  const hintId = `${id}hint`
  return (
    <div className={cx(base.text, styles.field, className)} role="group" aria-labelledby={labelId} aria-describedby={hint != null ? hintId : undefined}>
      <span id={labelId} className={styles.label}>
        {label}
      </span>
      {hint != null && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
      {children}
    </div>
  )
}
