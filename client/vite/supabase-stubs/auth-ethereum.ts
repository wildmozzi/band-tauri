/** @supabase/auth-js lib/web3/ethereum 빈 구현 (vite/supabaseSlim.ts). 지갑 로그인(signInWithWeb3)에서만 부른다 — 앱은 쓰지 않는다. 쓰면 바로 오류 */
function removed(): never {
  throw new Error('Supabase 이더리움 지갑 로그인은 이 앱 번들에서 뺐습니다(vite/supabaseSlim.ts).')
}

export const createSiweMessage = removed
export const fromHex = removed
export const getAddress = removed
export const toHex = removed
