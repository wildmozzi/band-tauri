/**
 * @supabase/auth-js lib/webauthn 빈 구현 (vite/supabaseSlim.ts). GoTrueClient는 생성자에서 WebAuthnApi를 만들기만 하고,
 * 나머지는 패스키 MFA(auth.mfa)에서만 부른다 — 앱은 쓰지 않는다. 쓰면 바로 오류.
 */
function removed(): never {
  throw new Error('Supabase 패스키(WebAuthn) MFA는 이 앱 번들에서 뺐습니다(vite/supabaseSlim.ts).')
}

export class WebAuthnApi {
  enroll = removed
  challenge = removed
  verify = removed
  authenticate = removed
  register = removed
}

export const deserializeCredentialCreationOptions = removed
export const deserializeCredentialRequestOptions = removed
export const serializeCredentialCreationResponse = removed
export const serializeCredentialRequestResponse = removed
