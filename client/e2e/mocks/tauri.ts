/**
 * 가짜 Tauri IPC (데스크톱 앱 화면을 웹 e2e로 검사할 때만, 테스트가 직접 install).
 * `@tauri-apps/api/core`의 isTauri()는 `globalThis.isTauri`, invoke는 `window.__TAURI_INTERNALS__.invoke`를 본다.
 * 엔진 커맨드는 `responses`의 값(없으면 null)을 돌려주고, 부른 커맨드 이름을 `window.__e2eTauriCalls`에 남긴다.
 * 실제 엔진·Rust 코드는 돌지 않는다 — 엔진 통계를 화면이 어떻게 보여 주는지만 본다.
 */
import type { Page } from '@playwright/test'
import type { DriverKind, EngineStats, LocalDescriptor } from '../../src/native/engineApi'

export interface FakeTauriResponses {
  engine_start?: LocalDescriptor
  engine_stats?: EngineStats
  /** 이 빌드의 지원 드라이버(P2-7). 빼면 null → 옛 엔진처럼 모든 드라이버를 보인다 */
  engine_supported_drivers?: DriverKind[]
  [cmd: string]: unknown
}

export async function installFakeTauri(page: Page, responses: FakeTauriResponses) {
  await page.addInitScript((canned: Record<string, unknown>) => {
    const calls: string[] = []
    const callArgs: { cmd: string; args: unknown }[] = []
    const callbacks = new Map<number, (v: unknown) => void>()
    let nextId = 1
    const w = window as unknown as Record<string, unknown>
    w.__e2eTauriCalls = calls
    w.__e2eTauriCallArgs = callArgs
    // 테스트가 실행 중에 응답을 바꿀 수 있게(setTauriResponse — 예: 엔진 통계를 장치 분실로)
    w.__e2eTauriResponses = canned
    // 엔진이 Channel 인자로 보내는 메시지 흉내(emitTauriChannel): 그 커맨드의 마지막 호출이 넘긴 채널에 순서 번호를 붙여 전한다
    const channelIndex = new Map<number, number>()
    w.__e2eTauriEmit = (cmd: string, arg: string, message: unknown): boolean => {
      const call = [...callArgs].reverse().find((c) => c.cmd === cmd)
      const id = (call?.args as Record<string, { id?: number } | undefined> | undefined)?.[arg]?.id
      const cb = id === undefined ? undefined : callbacks.get(id)
      if (id === undefined || !cb) return false
      const index = channelIndex.get(id) ?? 0
      channelIndex.set(id, index + 1)
      cb({ index, message })
      return true
    }
    w.isTauri = true
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args?: unknown) => {
        calls.push(cmd)
        callArgs.push({ cmd, args: args === undefined ? undefined : structuredClone(args) })
        // 실제 엔진처럼: 새로 시작하면 통계가 정상으로(테스트가 __engineStatsAfterStart로 지정, 한 번만)
        if (cmd === 'engine_start' && Object.prototype.hasOwnProperty.call(canned, '__engineStatsAfterStart')) {
          canned.engine_stats = canned.__engineStatsAfterStart
          delete canned.__engineStatsAfterStart
        }
        return Object.prototype.hasOwnProperty.call(canned, cmd) ? structuredClone(canned[cmd]) : null
      },
      transformCallback: (cb: (v: unknown) => void) => {
        const id = nextId++
        callbacks.set(id, cb)
        return id
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      convertFileSrc: (p: string) => p,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    }
  }, responses as Record<string, unknown>)
}

/** 실행 중에 커맨드 응답을 바꾼다(다음 호출부터) */
export function setTauriResponse(page: Page, cmd: string, value: unknown): Promise<void> {
  return page.evaluate(([c, v]) => {
    const canned = (window as unknown as { __e2eTauriResponses: Record<string, unknown> }).__e2eTauriResponses
    canned[c as string] = v
  }, [cmd, value] as const)
}

/** 지금까지 앱이 부른 Tauri 커맨드 */
export function tauriCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => [...((window as unknown as { __e2eTauriCalls?: string[] }).__e2eTauriCalls ?? [])])
}

/** 앱이 그 커맨드에 넘긴 인자들(부른 순서) */
export function tauriCallArgs(page: Page, cmd: string): Promise<unknown[]> {
  return page.evaluate(
    (c) => ((window as unknown as { __e2eTauriCallArgs?: { cmd: string; args: unknown }[] }).__e2eTauriCallArgs ?? []).filter((x) => x.cmd === c).map((x) => x.args),
    cmd,
  )
}

/**
 * 엔진이 커맨드의 Channel 인자로 보내는 메시지를 흉내 낸다(예: `engine_subscribe_mix`의 `onLevels` — 연주자별 레벨 묶음, P2-32).
 * 앱이 그 커맨드를 그 인자와 함께 부른 적이 없으면 false
 */
export function emitTauriChannel(page: Page, cmd: string, arg: string, message: unknown): Promise<boolean> {
  return page.evaluate(
    ([c, a, m]) => (window as unknown as { __e2eTauriEmit: (cmd: string, arg: string, message: unknown) => boolean }).__e2eTauriEmit(c as string, a as string, m),
    [cmd, arg, message] as const,
  )
}
