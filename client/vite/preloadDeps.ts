/**
 * 지연 조각의 "미리 받을 목록"에서 첫 화면이 이미 받은 묶음을 뺀다 (UI A+ 3단계 — 첫 화면 JS 줄이기, e2e/bundle-budget).
 *
 * vite는 동적 import마다 그 조각과 그 안쪽 묶음 전부의 파일 이름을 목록(`__vite__mapDeps`)으로 적어 두고, import() 전에 미리 받는다.
 * 그 목록에는 첫 화면이 정적으로 받는 묶음(index·react·supabase·kit core …)도 다 들어간다 — 그 묶음들은 앱 코드가 돌기 전에
 * 이미 받아 실행한 것이라(index.html의 엔트리와 그 정적 import) 다시 미리 받을 일이 없는데, 해시가 든 파일 이름이라 압축도 잘 안 된다
 * (첫 화면 묶음들 안의 목록이 gzip 약 4.3 kB였다). 그래서 **모든 엔트리가 정적으로 받는 묶음**만 목록에서 뺀다.
 * - 지연 조각만의 안쪽 묶음과 CSS는 그대로다(미리 받기·끊김 확인 — vite/lazyChunks.ts — 이 달라지지 않는다).
 * - 엔트리가 여럿이면 모두가 받는 것만 뺀다(어느 문서에서 그 조각을 불러도 이미 받은 것).
 * 앱 빌드와 e2e 빌드가 같이 쓴다.
 */
import type { Plugin, Rollup } from 'vite'

/** 엔트리 묶음들이 정적 import로 모두 받는 파일 이름(엔트리 자신 포함) */
export function firstLoadFiles(bundle: Rollup.OutputBundle): Set<string> {
  const perEntry: Set<string>[] = []
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== 'chunk' || !chunk.isEntry) continue
    const seen = new Set<string>()
    const walk = (file: string) => {
      if (seen.has(file)) return
      const dep = bundle[file]
      if (dep?.type !== 'chunk') return
      seen.add(file)
      dep.imports.forEach(walk)
    }
    walk(chunk.fileName)
    perEntry.push(seen)
  }
  const [first, ...rest] = perEntry
  return new Set(first ? Array.from(first).filter((f) => rest.every((s) => s.has(f))) : [])
}

/**
 * 첫 화면이 정적으로 받는 모듈을 묶음 둘로 모은다: 라이브러리(`vendor` — react·router·query·supabase)와 앱 코드(`first`).
 * 번들러가 알아서 나누면 "첫 화면과 어떤 지연 조각이 같이 쓰는 모듈"마다 작은 묶음이 따로 생겨(1 kB가 안 되는 것만 열여덟) 첫 화면이
 * 서른셋을 받았다 — 묶음마다 서로를 해시 든 이름으로 가져오는 줄과 압축 머리가 붙는다. 둘로 모으면 그만큼 준다.
 * 라이브러리를 따로 두는 까닭: 앱만 고친 배포에서는 그 묶음(첫 화면의 대부분)이 그대로라 다시 받지 않는다.
 * 지연 조각은 전과 같다(`$initial` — 엔트리가 정적으로 받는 모듈만 잡는다).
 */
export const FIRST_LOAD_CHUNKS = {
  groups: [
    { name: 'vendor', tags: ['$initial' as const], test: /node_modules/, priority: 2 },
    { name: 'first', tags: ['$initial' as const], priority: 1 },
  ],
}

export function slimPreloadDeps(): Plugin {
  let loaded = new Set<string>()
  return {
    name: 'band-slim-preload-deps',
    config: () => ({
      build: {
        rolldownOptions: { output: { codeSplitting: FIRST_LOAD_CHUNKS } },
        modulePreload: {
          // index.html의 modulepreload(hostType 'html')는 그대로 둔다 — 첫 화면이 받을 묶음 자체다.
          // JS 안의 목록에서만 뺀다. file은 동적 import가 가리키는 조각 — 그것은 늘 남긴다(첫 화면 묶음을 동적으로도 부르는 자리)
          resolveDependencies: (file: string, deps: string[], context: { hostType: 'html' | 'js' }) =>
            context.hostType === 'js' ? deps.filter((dep) => dep === file || !loaded.has(dep)) : deps,
        },
      },
    }),
    // vite가 목록을 적는 것(vite:build-import-analysis의 generateBundle)보다 먼저 돈다
    generateBundle: {
      order: 'pre',
      handler(_options, bundle) {
        loaded = firstLoadFiles(bundle)
      },
    },
  }
}
