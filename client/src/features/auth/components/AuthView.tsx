import { useRef, type FormEvent } from 'react'
import { Notice, Panel, TabPanel, Tabs, UiButton, uiText, useFocusInvalid } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { SERVICE_NAME } from '../../../shared/lib/brand'
import type { AuthMode } from '../authForm'
import type { AuthAlert } from '../useAuth'
import type { AuthForm } from '../useAuthForm'
import { AuthFeatures } from './AuthFeatures'
import { SignInFields, SignUpFields } from './AuthFields'
import styles from './AuthView.module.css'

const TAB_IDS = 'auth'
const MODE_LABEL = { signin: '로그인', signup: '회원가입' } satisfies Record<AuthMode, string>
const TABS = (['signin', 'signup'] as const).map((id) => ({ id, label: MODE_LABEL[id] }))

export interface AuthViewProps {
  form: AuthForm
  /** 로그인·가입·로그아웃의 결과 알림(AuthContext) */
  alert: AuthAlert | null
  /** 세션 확인이나 로그인·가입을 처리하는 중 */
  loading: boolean
  /** Supabase 환경변수가 있다. 없으면 입력을 막고 이유를 알린다 */
  isSupabaseReady: boolean
}

/** 로그인·회원가입 화면의 모양. 그리기만 한다 — 입력 상태와 제출은 useAuthForm */
export function AuthView({ form, alert, loading, isSupabaseReady }: AuthViewProps) {
  const { mode } = form
  const Fields = mode === 'signin' ? SignInFields : SignUpFields
  const formRef = useRef<HTMLFormElement>(null)
  useFocusInvalid(formRef, form.invalidAttempts)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void form.submit()
  }

  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.head}>
        <h1 className={styles.title}>{SERVICE_NAME}</h1>
        <p className={styles.sub}>음악가들을 위한 온라인 합주 플랫폼</p>
      </header>

      <Panel className={styles.card}>
        <Tabs touch idBase={TAB_IDS} label="로그인 또는 회원가입" items={TABS} value={mode} onChange={form.switchMode} />
        <TabPanel idBase={TAB_IDS} tab={mode}>
          {/* 브라우저의 검사 말풍선 대신 칸 아래에 이유를 보인다(noValidate) */}
          <form ref={formRef} className={styles.form} aria-label={MODE_LABEL[mode]} noValidate onSubmit={submit}>
            <Fields form={form} disabled={!isSupabaseReady} />

            {alert && (
              <Notice tone={alert.type === 'error' ? 'bad' : 'info'} role={alert.type === 'error' ? 'alert' : 'status'} className={styles.notice}>
                {alert.message}
              </Notice>
            )}
            {!isSupabaseReady && (
              <Notice tone="bad" className={styles.notice}>
                Supabase 환경변수가 설정되지 않았습니다. <code className={styles.code}>VITE_SUPABASE_URL</code>과{' '}
                <code className={styles.code}>VITE_SUPABASE_ANON_KEY</code>를 설정하세요.
              </Notice>
            )}

            <UiButton touch type="submit" variant="primary" disabled={loading || !isSupabaseReady}>
              {loading ? '처리 중...' : MODE_LABEL[mode]}
            </UiButton>
          </form>

          {mode === 'signup' && <p className={styles.help}>회원가입 후 이메일 확인이 필요합니다.</p>}
          <p className={styles.help}>
            {mode === 'signup' ? '이미 계정이 있으신가요? 로그인 탭을 선택하세요.' : '계정이 없으신가요? 회원가입 탭을 선택하세요.'}
          </p>
        </TabPanel>
      </Panel>

      <AuthFeatures />
    </div>
  )
}
