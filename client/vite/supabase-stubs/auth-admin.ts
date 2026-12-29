/**
 * @supabase/auth-js GoTrueAdminApi 줄인 구현 (vite/supabaseSlim.ts, UI A+ 3단계 — 첫 화면 gzip 약 1.3 kB).
 * 관리자 API(사용자 만들기·지우기·초대·링크 발급, MFA·OAuth 클라이언트 관리)는 service_role 키가 있어야 쓰는 서버용이다 —
 * 브라우저 앱은 쓰지 않는다. 그런데 GoTrueClient가 생성자에서 이것을 만들고 **로그아웃(auth.signOut)이 admin.signOut을 부르므로**
 * signOut만 원래 구현 그대로 남긴다(auth-js 2.87 GoTrueAdminApi.signOut — 올릴 때 supabaseSlim.test.ts가 쓰는 이름을 견준다).
 * 나머지를 쓰면 바로 오류.
 */
import { _request } from '@supabase/auth-js/dist/module/lib/fetch'
import { resolveFetch } from '@supabase/auth-js/dist/module/lib/helpers'
import { isAuthError, type AuthError } from '@supabase/auth-js/dist/module/lib/errors'
import { SIGN_OUT_SCOPES, type SignOutScope } from '@supabase/auth-js/dist/module/lib/types'

function removed(): never {
  throw new Error('Supabase 관리자 API(auth.admin)는 이 앱 번들에서 뺐습니다(vite/supabaseSlim.ts) — 서버에서 쓰세요.')
}

type Fetch = typeof fetch

export default class GoTrueAdminApi {
  protected url: string
  protected headers: Record<string, string>
  protected fetch: Fetch
  mfa = { listFactors: removed, deleteFactor: removed }
  oauth = { listClients: removed, createClient: removed, getClient: removed, updateClient: removed, deleteClient: removed, regenerateClientSecret: removed }

  constructor({ url = '', headers = {}, fetch }: { url?: string; headers?: Record<string, string>; fetch?: Fetch }) {
    this.url = url
    this.headers = headers
    this.fetch = resolveFetch(fetch)
  }

  /** 로그아웃: 그 JWT의 세션을 서버에서 끝낸다(scope: global·local·others) */
  async signOut(jwt: string, scope: SignOutScope = SIGN_OUT_SCOPES[0]): Promise<{ data: null; error: AuthError | null }> {
    if (SIGN_OUT_SCOPES.indexOf(scope) < 0) {
      throw new Error(`@supabase/auth-js: Parameter scope must be one of ${SIGN_OUT_SCOPES.join(', ')}`)
    }
    try {
      await _request(this.fetch, 'POST', `${this.url}/logout?scope=${scope}`, { headers: this.headers, jwt, noResolveJson: true })
      return { data: null, error: null }
    } catch (error) {
      if (isAuthError(error)) return { data: null, error }
      throw error
    }
  }

  inviteUserByEmail = removed
  generateLink = removed
  createUser = removed
  listUsers = removed
  getUserById = removed
  updateUserById = removed
  deleteUser = removed
}
