/// <reference types="vitest/config" />
import { defineConfig, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { bandServerProxy } from './vite/bandServerProxy.ts'
import { SUPABASE_SLIM_ALIAS, supabaseSlimModules } from './vite/supabaseSlim.ts'
import { recoverableLazyChunks } from './vite/lazyChunks.ts'
import { slimPreloadDeps } from './vite/preloadDeps.ts'
import { BROWSER_TARGET } from './vite/browserTargets.ts'
import { uiFonts } from './vite/uiFonts.ts'
import { themeBoot } from './vite/themeBoot.ts'

// 개발 서버 HTTPS
// - client/certs/{key,cert}.pem 이 있으면 그 인증서를 사용 (mkcert 권장, README 참고)
// - 없으면 @vitejs/plugin-basic-ssl 의 자체 서명 인증서로 대체
// 인증서 파일은 커밋하지 않는다 (.gitignore)
const keyPath = './certs/key.pem'
const certPath = './certs/cert.pem'
const hasLocalCert = fs.existsSync(keyPath) && fs.existsSync(certPath)

// 개발 실행에서 VITE_*_URL=auto면 앱이 이 개발 서버의 /__band_server/... 로 서버에 붙는다(P1-12b, vite/bandServerProxy)
const serverDir = fileURLToPath(new URL('../server', import.meta.url))
const plugins: PluginOption[] = [react(), bandServerProxy(serverDir), uiFonts(), themeBoot(), supabaseSlimModules(), recoverableLazyChunks(), slimPreloadDeps()]
if (!hasLocalCert) plugins.push(basicSsl())

// https://vitejs.dev/config/
export default defineConfig({
  plugins,
  // supabase-js의 storage·functions를 빈 구현으로(첫 묶음 축소, vite/supabaseSlim.ts). 테스트(vitest)도 같은 별칭
  resolve: { alias: SUPABASE_SLIM_ALIAS },
  // 브라우저 지원 하한(vite 5 기본값과 같게, vite/browserTargets.ts). CSS도 같은 하한으로 변환
  build: { target: BROWSER_TARGET, cssTarget: BROWSER_TARGET },
  // vitest는 node_modules를 변환 없이 불러와 위 별칭이 supabase-js 안쪽 import에 안 걸린다 — supabase-js만 변환해 번들과 같게
  test: { server: { deps: { inline: ['@supabase/supabase-js'] } } },
  server: {
    host: true,  // LAN에서 접근 가능하도록
    port: 5173,
    strictPort: true,  // 5173 사용 중이면 에러 (다른 포트로 안 넘어감)
    // cargo가 빌드하는 동안 src-tauri/target이 잠겨 감시 오류(EBUSY)가 쏟아진다 — Rust 쪽은 tauri dev가 본다
    watch: { ignored: ['**/src-tauri/**'] },
    ...(hasLocalCert
      ? { https: { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) } }
      : {}),
  },
})
