/**
 * 웹 관람 묶음 분리 규칙(docs/frontend-architecture.md 1절): 데스크톱 전용 엔진 런타임(연주 세션 본체·상태기계·관람 방송)은
 * runtimeLoader가 동적 import하는 nativeRuntime 묶음에만 있어야 한다. 다른 코드가 값으로 정적 import하면 웹 첫 묶음에
 * 다시 실린다(타입만 쓰는 `import type`은 빌드에서 지워지므로 괜찮다). 실제로 안 받는지는 e2e native-split이,
 * 하위 의존(relayLogic 등)까지 첫 화면 JS에 없는지는 e2e bundle-budget(빌드 산출물 검사)이 본다.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
/** 지연 묶음 전용 모듈 → 값으로 정적 import해도 되는 파일(그 묶음 안의 파일) */
const RUNTIME_ONLY: Record<string, string[]> = {
  nativeRuntime: [],
  performSession: ['native/nativeRuntime.ts'],
  mixBridge: ['native/nativeRuntime.ts'],
  // 관람 방송의 세 부분(#308 L5): mixBridge가 다시 내보내고, 소스는 링을, 방송은 소스를 쓴다
  // 방송도 링의 미리 채움 길이를 읽는다(레벨 틀의 지연 힌트, P2-32)
  mixRing: ['native/mixBridge.ts', 'native/mixSource.ts', 'native/mixBroadcaster.ts'],
  mixSource: ['native/mixBridge.ts', 'native/mixBroadcaster.ts'],
  mixBroadcaster: ['native/mixBridge.ts'],
  sessionLogic: ['native/performSession.ts'],
  // 데스크톱 연주 중에만 나오는 문구(#263 리뷰 M-1) — 첫 화면 모듈이 값으로 import하면 웹 첫 묶음에 다시 실린다
  performMessages: ['native/performSession.ts', 'native/deviceRecovery.ts'],
  // 음원 함께 재생(P2-38): 엔진 커맨드·내려받기·파일 변환·오류 문구. 서버 호출(backingApi)은 RoomProvider가 동적 import한다
  backingSession: ['native/performSession.ts'],
  // 연주 세션의 하위 객체(#308 H1): 세션만 값으로 import한다
  performRelay: ['native/performSession.ts'],
  peerConnector: ['native/performSession.ts'],
  deviceRecovery: ['native/performSession.ts'],
  performMetronome: ['native/performSession.ts'],
  // 재시작 상태와 판단(#308 H2, 순수 함수): 세션과 장치 재시작·메트로놈만 값으로 import한다
  restartLogic: ['native/performSession.ts', 'native/deviceRecovery.ts', 'native/performMetronome.ts'],
  performErrorText: ['native/performSession.ts', 'native/performRelay.ts', 'native/peerConnector.ts', 'native/performMetronome.ts'],
  backingEngine: ['native/nativeRuntime.ts', 'native/backingConvert.ts'],
  // 관객 PA(P2-30): 세션은 런타임 묶음만, 규칙(순수 함수)은 세션만 값으로 import한다. 첫 화면 코드(스토어·RoomProvider)는 형식과
  // 빈 값(paView)만 쓴다
  paSession: ['native/nativeRuntime.ts'],
  paLogic: ['native/paSession.ts'],
  // 엔진 오류 코드 목록·코드로 가르기·화면 안내(#309 H1): 첫 화면 코드는 engineEnv의 engineErrorMessage만 쓴다(묶음 예산, #323).
  // 아래는 데스크톱 지연 묶음(연주 세션·연주자 UI·오디오 설정 본체·측정·진단 버튼) 안의 파일이다 — 첫 화면 JS에 없는 것은 묶음 예산 e2e가 본다
  engineErrors: [
    'native/backingEngine.ts',
    'native/performSession.ts',
    'features/room/hooks/useEngineRecording.ts',
    'features/settings/testMonitorController.ts',
    'features/settings/hooks/useLoopbackMeasure.ts',
    'features/settings/hooks/useEchoMeasure.ts',
    'features/settings/useDiagnosticsExport.ts',
  ],
  backingConvert: ['native/backingSession.ts'],
  // 내려받아 엔진에 싣기(#308 L6): 음원 세션의 하위 객체
  backingLoader: ['native/backingSession.ts'],
  backingPrefs: ['native/backingSession.ts'],
  backingLogic: ['native/backingSession.ts', 'native/backingConvert.ts', 'native/backingPrefs.ts', 'features/room/hooks/useBackingControls.ts', 'features/room/backingModel.ts', 'features/room/dev/previewBacking.ts'],
  backingMessages: ['native/backingSession.ts', 'native/backingLoader.ts', 'native/backingConvert.ts', 'features/room/backingApi.ts', 'features/room/hooks/useBackingControls.ts', 'features/room/hooks/useBackingPicker.ts', 'features/room/dev/previewBacking.ts'],
  backingApi: [],
  // 테스트 모니터 리셋 문구·상한: 설정의 testMonitorController가 동적 import만 한다
  testMonitorReset: [],
  // 루프백 보정값 저장소: 지연 묶음(엔진 런타임·연주자 UI·오디오 설정 화면)만 쓴다. 첫 화면 코드(Navigation)는 이벤트 이름을
  // audioSettingsEvents에서 받고, 설정의 testMonitorController는 동적 import한다
  loopbackOffsetStore: ['native/nativeRuntime.ts', 'features/room/hooks/useMetronomeControls.ts', 'features/room/components/desktop/MetronomeSection.tsx', 'features/settings/hooks/useLoopbackMeasure.ts'],
  // 내 클릭 설정 저장값(볼륨·소리, P2-31): 앱 전역 RoomProvider가 데스크톱 앱에서만 동적 import한다(PR #296 리뷰 M-1)
  metronomePrefs: [],
  // 앱 업데이트 본체(+ @tauri-apps/plugin-updater): 데스크톱 지연 묶음(배너·설정 화면)만. 첫 화면 코드는 native/updaterGate를 쓴다(#266)
  // (모양만 그리는 components/UpdateBanner·UpdateSection·UpdateInstallButton은 타입만 쓴다)
  updater: ['features/settings/UpdateNotice.tsx', 'features/settings/UpdateSettingsSection.tsx'],
  // 배너는 UpdateNoticeGate가 동적 import만 한다(#266)
  UpdateNotice: [],
  // 진단 내보내기: 설정 화면(지연 묶음)만 절을 직접 import하고, 합주실용 버튼은 공개 API(index.ts)가 preloadable로 동적 import만 한다(#266)
  DiagnosticsSection: ['features/settings/components/AudioSettingsView.tsx'],
  DiagnosticsExportButton: [],
  useDiagnosticsExport: ['features/settings/AudioSettings.tsx', 'features/settings/components/DiagnosticsSection.tsx', 'features/settings/DiagnosticsExportButton.tsx'],
  // 오디오 설정의 모양: 설정 지연 묶음의 입구와 미리보기(개발·e2e 빌드)만 — 첫 화면 코드는 index.ts의 loadAudioSettings로만 받는다
  AudioSettingsView: ['features/settings/AudioSettings.tsx', 'features/settings/dev/SettingsPreview.tsx'],
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

describe('엔진 런타임은 지연 묶음에만', () => {
  it('nativeRuntime·performSession·mixBridge·sessionLogic을 값으로 정적 import하는 곳은 그 묶음 안뿐', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/')
      const text = readFileSync(file, 'utf8')
      // 값 import·re-export(`from '…'`)와 부수효과 import(`import '…'`) 모두. 확장자를 붙인 경로('./performSession.ts')도 (#216 리뷰 L-3)
      for (const m of text.matchAll(/^(import|export)\s+(?!type\b)(?:[^;'"]*?from\s+)?['"]([^'"]+)['"]/gms)) {
        const name = m[2].split('/').pop()!.replace(/\.(ts|tsx|js|mjs)$/, '')
        const allowed = RUNTIME_ONLY[name]
        if (allowed && !allowed.includes(rel)) offenders.push(`${rel} → ${m[2]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  // 엔진 진단 줄 문구(#250): engineDiagLines(EngineDiagnostics가 쓴다)는 performerUi 지연 묶음이다. 첫 화면 모듈(roomDetailModel 등)이
  // engineDiagFormat을 값으로 import하면 공유 모듈이 되어 릴레이·송신 큐 문구가 웹 첫 묶음에 다시 실린다(피어 툴팁은 peerDiagFormat)
  it('engineDiagFormat을 값으로 정적 import하는 곳은 engineDiagLines뿐', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/')
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/^(import|export)\s+(?!type\b)(?:[^;'"]*?from\s+)?['"]([^'"]+)['"]/gms)) {
        const name = m[2].split('/').pop()!.replace(/\.(ts|tsx|js|mjs)$/, '')
        if (name === 'engineDiagFormat' && rel !== 'features/room/components/desktop/engineDiagLines.ts') offenders.push(`${rel} → ${m[2]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

/**
 * 첫 화면 묶음(main.tsx에서 값 import·re-export로 닿는 모듈)에 엔진 커맨드 래퍼가 들어오지 않는다(#353 재리뷰 L-e).
 * 첫 화면 코드는 isNativeApp·engineErrorMessage·엔진 상수를 engineEnv에서 가져온다 — engineApi를 값으로 가져오면 커맨드 래퍼 전부와
 * `@tauri-apps/api/core`가 첫 화면 JS에 실린다. 묶음 예산 e2e도 잡지만 어느 import 때문인지는 이 시험이 경로로 알려 준다.
 * 동적 import()는 따라가지 않는다. 값이 하나도 없는 import(`import { type A }`)는 빌드에서 지워지므로 따라가지 않는다.
 */
const FIRST_LOAD_FORBIDDEN = ['native/engineApi.ts', '@tauri-apps/api/core']

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return spec
  const base = join(from, '..', spec).replace(/\\/g, '/')
  const exact = base.replace(/\.(js|mjs)$/, '')
  for (const c of [base, `${exact}.ts`, `${exact}.tsx`, `${exact}/index.ts`, `${exact}/index.tsx`]) {
    try {
      if (readdirSync(join(c, '..')).includes(c.split('/').pop()!) && /\.(ts|tsx)$/.test(c)) return c
    } catch {
      // 폴더가 없다
    }
  }
  return null
}

/** 그 파일이 값으로 정적 import·re-export하는 것(파일은 절대 경로, 패키지는 이름) */
function valueImports(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  const out: string[] = []
  for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)([^;'"]*?)\s*(?:from\s+)?['"]([^'"]+)['"]/gms)) {
    const clause = m[1].trim()
    const braces = /^\{([^}]*)\}$/.exec(clause)
    // `{ type A, type B }`처럼 값이 없는 것은 빌드에서 지워진다
    if (braces && braces[1].split(',').map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith('type '))) continue
    if (clause.endsWith('import(') || /\bimport\($/.test(clause)) continue
    const target = resolveImport(file, m[2])
    if (target) out.push(target)
  }
  return out
}

describe('첫 화면 묶음에 엔진 커맨드 래퍼가 없다', () => {
  it('main.tsx에서 값 import로 engineApi·@tauri-apps/api/core에 닿지 않는다', () => {
    const start = join(SRC, 'main.tsx').replace(/\\/g, '/')
    const cameFrom = new Map<string, string | null>([[start, null]])
    const queue = [start]
    const hits: string[] = []
    while (queue.length) {
      const file = queue.shift()!
      for (const next of valueImports(file)) {
        if (cameFrom.has(next)) continue
        cameFrom.set(next, file)
        const rel = next.startsWith('/') || /^[A-Za-z]:/.test(next) ? relative(SRC, next).replace(/\\/g, '/') : next
        if (FIRST_LOAD_FORBIDDEN.includes(rel)) {
          const chain: string[] = []
          for (let at: string | null = next; at; at = cameFrom.get(at) ?? null) chain.unshift(at.includes('/src/') ? relative(SRC, at).replace(/\\/g, '/') : at)
          hits.push(chain.join(' → '))
          continue
        }
        if (/\.(ts|tsx)$/.test(next) && (next.startsWith('/') || /^[A-Za-z]:/.test(next))) queue.push(next)
      }
    }
    expect(cameFrom.size, '첫 화면 모듈을 찾았다').toBeGreaterThan(50)
    expect(hits).toEqual([])
  })
})
