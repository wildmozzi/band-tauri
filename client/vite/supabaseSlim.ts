/**
 * supabase-js 첫 묶음 줄이기 (P2-25b, perf/supabase-slim).
 *
 * 클라이언트는 Supabase의 auth·postgrest(from/rpc)·realtime(channel)만 쓴다. Storage는 쓰지 않고(게시글 이미지·프로필 사진은
 * 서버가 발급한 서명 URL로 올린다 — features/community/storageApi.ts, #179), Edge Functions도 쓰지 않는다.
 * 그런데 createClient는 생성자에서 StorageClient를 만들고(그 안에 iceberg-js까지) functions-js를 정적 import해서
 * 둘이 첫 묶음에 늘 실렸다(gzip 약 7.7 kB). 그래서 빌드에서 이 두 패키지만 빈 구현(supabase-stubs/)으로 바꾼다.
 * - SupabaseClient 자체(인증 세션 저장 키·토큰 갱신 → postgrest 헤더·realtime setAuth 연결)는 그대로라 인증 동작은 같다.
 * - 빈 구현은 조용히 실패하지 않는다: storage를 건드리거나 functions를 쓰면 바로 이 파일을 가리키는 오류를 던진다.
 * - supabase-js를 올릴 때 이 두 패키지에서 새 이름을 가져오면 supabaseSlim.test.ts가 실패한다(설치된 supabase-js 소스를 읽어 비교).
 * Storage·Functions를 클라이언트에서 쓰게 되면 그 경로만 원래 패키지를 동적 import하고 여기 별칭을 정리한다.
 *
 * 패키지 안쪽 모듈은 별칭으로 고를 수 없어(상대 경로, 다른 패키지도 쓰는 이름) supabaseSlimModules 플러그인이 가져오는 쪽까지 보고 바꾼다(P2-35 ①):
 * - postgrest-js(CJS)의 tslib → __importDefault 하나. CJS의 require는 tslib 전체를 싣는데 쓰는 것은 그것뿐이다.
 *   auth-js 등의 ESM import는 건드리지 않는다(쓰는 도우미만 남는다).
 * - auth-js의 lib/webauthn(패스키 MFA)·lib/web3/ethereum(지갑 로그인) → 쓰면 바로 오류를 던지는 빈 구현. 앱은 이메일 로그인만 쓴다.
 *   쓰게 되면 아래 SUPABASE_SLIM_MODULES에서 그 항목부터 뺀다.
 * - auth-js의 GoTrueAdminApi(관리자 API — service_role 키가 있어야 쓰는 서버용) → 로그아웃이 쓰는 signOut만 남긴 구현(supabase-stubs/auth-admin.ts).
 * - realtime-js의 RealtimePresence(접속자 목록 — 앱은 DB 변경 알림만 쓴다) → 쓰면 바로 오류를 던지는 빈 구현.
 * 가져오는 이름이 늘거나 파일이 옮겨지면 supabaseSlim.test.ts가, 다시 실리면 e2e/bundle-budget이 실패한다.
 */
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const stub = (name: string) => fileURLToPath(new URL(`./supabase-stubs/${name}.ts`, import.meta.url))

/** vite resolve.alias — 앱 빌드·e2e 빌드·vitest가 같이 쓴다 */
export const SUPABASE_SLIM_ALIAS: Record<string, string> = {
  '@supabase/storage-js': stub('storage-js'),
  '@supabase/functions-js': stub('functions-js'),
}

/** 패키지 안쪽 모듈 바꾸기: importer(그 패키지 안의 파일)가 source로 가져올 때만 */
export const SUPABASE_SLIM_MODULES: readonly { importer: RegExp; source: string; stub: string }[] = [
  { importer: /\/@supabase\/postgrest-js\/dist\/cjs\/\w+\.js$/, source: 'tslib', stub: stub('tslib-import-default') },
  { importer: /\/@supabase\/auth-js\/dist\/module\/GoTrueClient\.js$/, source: './lib/webauthn', stub: stub('auth-webauthn') },
  { importer: /\/@supabase\/auth-js\/dist\/module\/GoTrueClient\.js$/, source: './lib/web3/ethereum', stub: stub('auth-ethereum') },
  { importer: /\/@supabase\/auth-js\/dist\/module\/(GoTrueClient|AuthAdminApi|index)\.js$/, source: './GoTrueAdminApi', stub: stub('auth-admin') },
  { importer: /\/@supabase\/realtime-js\/dist\/module\/(RealtimeChannel|index)\.js$/, source: './RealtimePresence', stub: stub('realtime-presence') },
]

/** 앱 빌드·e2e 빌드·개발 서버(의존성 사전 묶음)에 똑같이 걸린다 — 뺀 기능을 쓰면 개발 중에도 같은 오류가 난다. vitest는 노드용 CJS를 써서 걸리지 않는다 */
export function supabaseSlimModules(): Plugin {
  const name = 'band-supabase-slim'
  const resolveId = (source: string, importer: string | undefined): string | null => {
    if (!importer) return null
    return SUPABASE_SLIM_MODULES.find((m) => m.source === source && m.importer.test(importer.replace(/\\/g, '/')))?.stub ?? null
  }
  return {
    name,
    enforce: 'pre',
    // 사전 묶음은 앱 플러그인을 거치지 않으므로 따로 건다
    config: () => ({ optimizeDeps: { rolldownOptions: { plugins: [{ name, resolveId }] } } }),
    resolveId,
  }
}
