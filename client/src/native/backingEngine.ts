/**
 * 음원 함께 재생(P2-38) 엔진 커맨드 래퍼 — 계약: docs/overhaul/native-engine-design.md 1.6절·4절. 타입은 engineApi.ts에 있다.
 * 데스크톱 지연 묶음(nativeRuntime)에만 싣는다: engineApi에 두면 첫 화면 JS에 실린다(nativeSplit.test).
 *
 * **raw 본문과 postMessage 대체 경로**(#300 리뷰 L6): Tauri는 보통 `ipc:` 커스텀 프로토콜(fetch)로 부르지만, 그 fetch가 한 번이라도
 * 실패하면(CSP·일시 오류) 그 페이지가 끝날 때까지 postMessage로만 보낸다(tauri `scripts/ipc-protocol.js` `customProtocolIpcFailed`).
 * postMessage에서는 `Uint8Array`가 숫자 배열 JSON이 되어 raw 본문 커맨드가 `backing-raw-required`로 거부된다. 그래서
 * 1. 본문을 보내기 전에 **빈 본문**으로 raw가 통하는지 물어 본다(수십 MB를 숫자 배열로 풀어 보내고 나서야 아는 일을 피한다).
 * 2. 막혔으면 같은 커맨드에 `{ base64 }` JSON을 보낸다. 한 번 막히면 되돌아오지 않으므로 그 뒤로는 묻지 않는다.
 * 3. 묻고 보내는 사이에 막히면: 스템은 다시 보내면 되고(같은 스템은 바꿔 넣는다), 원본 조각은 이미 붙었을 수 있어
 *    `RawIpcLostError`로 알려 부른 쪽이 변환을 처음부터 다시 한다(조각이 두 번 들어가지 않게).
 */
import { engineErrorCode } from './engineErrors'
import {
  invoke,
  type BackingAction,
  type BackingControl,
  type BackingConvertProbe,
  type BackingConvertStatus,
  type BackingInfo,
  type BackingPlan,
  type BackingStemInfo,
  type BackingStemName,
  type BackingTransport,
} from './engineApi'

/** 어댑터(`commands.rs` raw_body)가 raw가 아닌 본문을 거부할 때의 code */
const RAW_REQUIRED = 'backing-raw-required'

/** raw 본문이 보내는 도중에 막혔다. 부른 쪽이 그 작업을 처음부터 다시 하면 base64로 간다 */
export class RawIpcLostError extends Error {
  constructor() {
    super('raw IPC가 막혀 대체 경로로 바뀌었습니다')
    this.name = 'RawIpcLostError'
  }
}

/** 이 페이지에서 raw 본문이 막혔다(Tauri의 전환과 같이 새로고침 전까지 풀리지 않는다) */
let rawBlocked = false

/** 테스트 전용 */
export function resetRawIpcForTest(): void {
  rawBlocked = false
}

const isRawRequired = (err: unknown): boolean => engineErrorCode(err) === RAW_REQUIRED

/** 바이트 → base64. 3의 배수씩 끊어 이어 붙인다(한 번에 넘기면 인자 수 한도를 넘는다) */
export function toBase64(bytes: Uint8Array): string {
  const STEP = 3 * 8192
  let out = ''
  for (let i = 0; i < bytes.length; i += STEP) {
    out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + STEP) as unknown as number[]))
  }
  return out
}

type RawBody = Uint8Array | { base64: string }

/** raw 본문 하나를 보낸다. `resend`: 보내는 도중 막혔을 때 같은 본문을 다시 보내도 되는 커맨드인가 */
async function sendRaw<T>(bytes: Uint8Array, resend: boolean, call: (body: RawBody) => Promise<T>): Promise<T> {
  if (!rawBlocked) {
    // 빈 조각은 변환 중이어도 아무것도 바꾸지 않는다. 변환 중이 아니면 다른 오류가 나는데, raw가 통했다는 답으로는 충분하다
    await invoke<unknown>('engine_backing_convert_push', new Uint8Array(0)).catch((err) => {
      rawBlocked = isRawRequired(err)
    })
  }
  if (rawBlocked) return call({ base64: toBase64(bytes) })
  try {
    return await call(bytes)
  } catch (err) {
    if (!isRawRequired(err)) throw err
    rawBlocked = true
    if (!resend) throw new RawIpcLostError()
    return call({ base64: toBase64(bytes) })
  }
}

/** 음원 적재 시작(이전 곡·진행 중 적재는 버린다). 엔진이 꺼져 있어도 된다. 한도를 넘으면 에러 */
export function engineBackingBegin(trackId: string, stems: BackingStemInfo[], durationFrames: number): Promise<null> {
  return invoke<null>('engine_backing_begin', { trackId, stems, durationFrames })
}

/** 스템 하나(Ogg Opus 파일 바이트, 24 MB까지)를 raw 본문으로 넘긴다. `trackId`는 ASCII. 실패하면 같은 스템을 다시 보낼 수 있다 */
export function engineBackingLoadStem(trackId: string, stem: BackingStemName, bytes: Uint8Array): Promise<null> {
  return sendRaw(bytes, true, (body) => invoke<null>('engine_backing_load_stem', body, { headers: { trackId, stem } }))
}

/** 색인·검증. 실패하면 적재분을 버리고 에러(`backing-…` 코드로 시작) */
export function engineBackingCommit(trackId: string): Promise<BackingInfo> {
  return invoke<BackingInfo>('engine_backing_commit', { trackId })
}

/** 재생을 멈추고 곡을 내린다 */
export function engineBackingUnload(): Promise<null> {
  return invoke<null>('engine_backing_unload')
}

/**
 * 계획 적용(재생·정지·이동). 지금 계획과 같으면 아무것도 하지 않는다. 곡이 끝난 뒤(`ended`) `startUs` 없이 보낸 재생은
 * 같은 값이어도 다시 튼다. 실행 중인 엔진에서만
 */
export function engineSetBackingTransport(trackId: string, transport: BackingTransport): Promise<BackingPlan> {
  return invoke<BackingPlan>('engine_set_backing_transport', { trackId, transport })
}

/**
 * 조작 값 계산(엔진은 바뀌지 않는다): 재생·이동은 지금 + 1초의 `startUs`, 일시정지는 지금 위치. `posFrames`는 재생(없으면 지금 위치,
 * 곡 끝이면 처음)·이동(필수)에 쓴다. 아직 기준 시계를 모르면 일시정지와 `posFrames` 없는 재생은 `backing-unsynced: …`로 거부된다. 멈춘 채 이동하면 `playing: false`다. 실행 중인 엔진에서만
 */
export function enginePlanBackingTransport(trackId: string, action: BackingAction, posFrames?: number): Promise<BackingControl> {
  return invoke<BackingControl>('engine_plan_backing_transport', { trackId, action, posFrames: posFrames ?? null })
}

/** 트랙 켜기/끄기(방 공통 값을 그대로 적용). 적지 않은 트랙은 그대로 */
export function engineSetBackingStems(trackId: string, on: Partial<Record<BackingStemName, boolean>>): Promise<null> {
  return invoke<null>('engine_set_backing_stems', { trackId, on })
}

/** 음원 전체 음량(0..4)·뮤트·트랙별 음량(0..4). 내 장치 출력에만, 엔진 재시작 간 유지 */
export function engineSetBackingGain(gain: number, muted: boolean, stems?: Partial<Record<BackingStemName, number>>): Promise<null> {
  return invoke<null>('engine_set_backing_gain', { gain, muted, stems: stems ?? null })
}

/**
 * 올릴 파일 변환 시작: 원본 `sourceBytes`바이트(50 MB까지)를 받을 작업자를 띄우고 **변환 번호**를 돌려준다. 아래 커맨드는 모두
 * 그 번호를 받는다 — 취소한 옛 업로드가 늦게 부른 커맨드가 새 변환을 건드리지 않는다(`backing-stale-convert`, 취소는 무시).
 * 진행 중이던 변환은 버린다. 엔진이 꺼져 있어도 된다
 */
export function engineBackingConvertBegin(sourceBytes: number): Promise<number> {
  return invoke<number>('engine_backing_convert_begin', { sourceBytes })
}

/** 원본 조각(4 MiB까지)을 raw 본문으로. 받은 바이트 수. 보내는 도중 raw가 막히면 `RawIpcLostError` — 변환을 `begin`부터 다시 한다 */
export function engineBackingConvertPush(convertId: number, chunk: Uint8Array): Promise<{ received: number }> {
  return sendRaw(chunk, false, (body) => invoke<{ received: number }>('engine_backing_convert_push', body, { headers: { convertId: String(convertId) } }))
}

/** 다 받은 원본을 열어 모양·품질 경고. 실패하면(형식·채널·길이·변환기가 멈춤) 그 변환은 끝난다 */
export function engineBackingConvertOpen(convertId: number): Promise<BackingConvertProbe> {
  return invoke<BackingConvertProbe>('engine_backing_convert_open', { convertId })
}

/** 변환 시작(`open` 뒤) */
export function engineBackingConvertStart(convertId: number): Promise<null> {
  return invoke<null>('engine_backing_convert_start', { convertId })
}

export function engineBackingConvertStatus(convertId: number): Promise<BackingConvertStatus> {
  return invoke<BackingConvertStatus>('engine_backing_convert_status', { convertId })
}

/** 끝난 변환의 Ogg Opus 바이트(실패면 그 에러). raw가 막힌 페이지에서는 숫자 배열로 온다 — `Uint8Array`가 둘 다 받는다 */
export async function engineBackingConvertFinish(convertId: number): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer | number[]>('engine_backing_convert_finish', { convertId }))
}

/** 변환 취소(그 번호가 지금 변환이 아니면 아무것도 하지 않는다) */
export function engineBackingConvertCancel(convertId: number): Promise<null> {
  return invoke<null>('engine_backing_convert_cancel', { convertId })
}

/** 올릴 파일 변환이 쓰는 조각(backingConvert) */
export interface BackingConverter {
  convertBegin(sourceBytes: number): Promise<number>
  convertPush(convertId: number, chunk: Uint8Array): Promise<{ received: number }>
  convertOpen(convertId: number): Promise<BackingConvertProbe>
  convertStart(convertId: number): Promise<unknown>
  convertStatus(convertId: number): Promise<BackingConvertStatus>
  convertFinish(convertId: number): Promise<Uint8Array>
  convertCancel(convertId: number): Promise<unknown>
}

/** BackingSession이 쓰는 엔진 표면(시험에서 가짜로 바꾼다) */
export interface BackingEngine extends BackingConverter {
  begin(trackId: string, stems: BackingStemInfo[], durationFrames: number): Promise<unknown>
  loadStem(trackId: string, stem: BackingStemName, bytes: Uint8Array): Promise<unknown>
  commit(trackId: string): Promise<BackingInfo>
  unload(): Promise<unknown>
  setTransport(trackId: string, transport: BackingTransport): Promise<BackingPlan>
  plan(trackId: string, action: BackingAction, posFrames?: number): Promise<BackingControl>
  setStems(trackId: string, on: Partial<Record<BackingStemName, boolean>>): Promise<unknown>
  setGain(gain: number, muted: boolean, stems?: Partial<Record<BackingStemName, number>>): Promise<unknown>
}

export const tauriBackingEngine: BackingEngine = {
  begin: engineBackingBegin,
  loadStem: engineBackingLoadStem,
  commit: engineBackingCommit,
  unload: engineBackingUnload,
  setTransport: engineSetBackingTransport,
  plan: enginePlanBackingTransport,
  setStems: engineSetBackingStems,
  setGain: engineSetBackingGain,
  convertBegin: engineBackingConvertBegin,
  convertPush: engineBackingConvertPush,
  convertOpen: engineBackingConvertOpen,
  convertStart: engineBackingConvertStart,
  convertStatus: engineBackingConvertStatus,
  convertFinish: engineBackingConvertFinish,
  convertCancel: engineBackingConvertCancel,
}
