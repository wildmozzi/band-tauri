import type { ComponentProps } from 'react'
import { FormField, Select, TextInput, type SelectOption } from '../../../shared/ui/kit'
import { latestBirthDate, PASSWORD_MIN, type Gender, type RequiredAuthField } from '../authForm'
import type { AuthForm } from '../useAuthForm'
import styles from './AuthFields.module.css'

const GENDER_LABEL = '성별 (선택)'
const GENDERS: readonly SelectOption<Gender>[] = [
  { value: 'prefer_not_to_say', label: '선택 안 함' },
  { value: 'male', label: '남성' },
  { value: 'female', label: '여성' },
  { value: 'other', label: '기타' },
]

interface FieldsProps {
  form: AuthForm
  disabled: boolean
}

interface RequiredFieldProps extends FieldsProps, Pick<ComponentProps<typeof TextInput>, 'type' | 'autoComplete' | 'placeholder' | 'minLength' | 'max'> {
  field: RequiredAuthField
  label: string
}

/** 꼭 써야 하는 글자 칸 하나. name은 비밀번호 관리자가 칸을 알아보는 단서다 */
function RequiredField({ form, field, label, ...input }: RequiredFieldProps) {
  return (
    <FormField label={label} error={form.errorOf(field)}>
      {(control) => (
        <TextInput touch required {...control} {...input} name={field} value={form.values[field]} onChange={(e) => form.set({ [field]: e.target.value })} />
      )}
    </FormField>
  )
}

/** 두 탭에 다 있는 이메일 — 비밀번호 관리자에게는 계정 이름이다 */
function EmailField(props: FieldsProps) {
  return <RequiredField {...props} field="email" label="이메일" type="email" autoComplete="username" placeholder="you@example.com" />
}

function PasswordField(props: FieldsProps & { autoComplete: 'current-password' | 'new-password' }) {
  return <RequiredField {...props} field="password" label="비밀번호" type="password" placeholder={`${PASSWORD_MIN}자 이상 입력`} minLength={PASSWORD_MIN} />
}

export function SignInFields(props: FieldsProps) {
  return (
    <>
      <EmailField {...props} />
      <PasswordField {...props} autoComplete="current-password" />
    </>
  )
}

export function SignUpFields(props: FieldsProps) {
  const { form, disabled } = props
  return (
    <>
      <RequiredField {...props} field="name" label="이름" autoComplete="name" placeholder="홍길동" />
      <RequiredField {...props} field="nickname" label="닉네임" autoComplete="nickname" placeholder="멋진기타리스트" />
      <EmailField {...props} />
      <div className={styles.row}>
        <RequiredField {...props} field="birthDate" label="생년월일" type="date" autoComplete="bday" max={latestBirthDate()} />
        <FormField label={GENDER_LABEL}>
          {(control) => (
            <Select
              touch
              {...control}
              label={GENDER_LABEL}
              name="gender"
              value={form.values.gender}
              onChange={(gender) => form.set({ gender })}
              options={GENDERS}
              disabled={disabled}
            />
          )}
        </FormField>
      </div>
      <FormField label="전화번호 (선택)">
        {(control) => (
          <TextInput
            touch
            {...control}
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="010-1234-5678"
            value={form.values.phone}
            onChange={(e) => form.set({ phone: e.target.value })}
            disabled={disabled}
          />
        )}
      </FormField>
      <PasswordField {...props} autoComplete="new-password" />
      <RequiredField
        {...props}
        field="passwordConfirm"
        label="비밀번호 확인"
        type="password"
        autoComplete="new-password"
        placeholder="비밀번호 재입력"
        minLength={PASSWORD_MIN}
      />
    </>
  )
}
