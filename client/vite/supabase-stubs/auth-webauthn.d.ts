/**
 * @supabase/auth-js lib/webauthn 빈 구현 (vite/supabaseSlim.ts). GoTrueClient는 생성자에서 WebAuthnApi를 만들기만 하고,
 * 나머지는 패스키 MFA(auth.mfa)에서만 부른다 — 앱은 쓰지 않는다. 쓰면 바로 오류.
 */
declare function removed(): never;
export declare class WebAuthnApi {
    enroll: typeof removed;
    challenge: typeof removed;
    verify: typeof removed;
    authenticate: typeof removed;
    register: typeof removed;
}
export declare const deserializeCredentialCreationOptions: typeof removed;
export declare const deserializeCredentialRequestOptions: typeof removed;
export declare const serializeCredentialCreationResponse: typeof removed;
export declare const serializeCredentialRequestResponse: typeof removed;
export {};
