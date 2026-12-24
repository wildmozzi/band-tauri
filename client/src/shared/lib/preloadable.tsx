/**
 * 미리 받아 둘 수 있는 지연 모듈의 컴포넌트 (웹 첫 묶음 축소).
 *
 * 데스크톱 앱에서만 그리는 화면 조각(연주자 전용 UI 등)을 지연 묶음으로 빼되, 데스크톱 앱은 첫 그리기 전에 preload()를 기다려
 * 그 조각이 처음부터 바로 그려지게 한다(Suspense 폴백·깜빡임 없음 — 받아 둔 모듈의 컴포넌트를 그대로 그린다).
 * 받아 두지 않은 곳(웹, 또는 데스크톱 preload 실패)에서 그리게 되면 그때 받아 그린다(폴백 null).
 *
 * 받기 실패는 그 조각에서 끝난다(#221 리뷰 M-1): 작은 에러 경계가 "불러오지 못했습니다 + 다시 시도"를 보여 주고 앱의 나머지는
 * 그대로 돈다(#216 DeferredPerformSession과 같은 방향). React.lazy는 한 번 거절된 결과를 영구히 기억하므로, 다시 시도는
 * lazy를 새로 만들어 preload()를 다시 부른다(preload도 실패를 기억하지 않는다).
 * 다시 시도로 회복하지 못하는 실패도 있다(배포로 없어진 묶음, 안쪽 묶음의 실패를 기억하는 WebKit) — 거듭 실패하면 안내에 repeated를 알려
 * 새로고침을 줄 수 있게 한다. CSS를 못 받은 것도 실패로 온다(vite/lazyChunks).
 * 한 인스턴스는 처음 정한 그리기 방식(받아 둔 컴포넌트 / 지연)을 끝까지 쓴다 — 도중에 바꾸면 하위 트리가 리마운트돼
 * 녹음·측정 같은 지역 상태가 초기화된다(#221 리뷰 L-1).
 * 받는 동안의 자리(fallback)와 실패 안내의 모양은 쓰는 쪽이 바꿀 수 있다(renderError — 자리가 좁거나 새 디자인 화면일 때). 경계와 다시 시도 방식은 같다.
 * 다시 시도 뒤 포커스는 body로 빠지지 않는다(#278 리뷰 L-2): 누르는 순간 이 조각을 연 요소(처음 그릴 때 포커스가 있던 곳)로 돌려
 * 열린 대화상자가 닫힐 때 그리로 돌아가게 하고, 또 실패하면 새 안내의 첫 버튼으로, 열렸는데 포커스를 잃었으면 조각의 첫 버튼으로 옮긴다.
 * 받은 조각이 그리다가 낸 오류(실행 오류)는 "불러오지 못했습니다"가 아니다(P2-39 ②) — 받기 실패는 ModuleLoadError로 감싸 구분한다.
 * 실행 오류도 기본은 그 조각 자리에서 잡아 "문제가 생겼습니다 + 다시 시도"(대화상자면 닫기도)를 보인다: 머리글의 창·합주실 화면 안의 패널 하나 때문에
 * 화면 전체나 합주 세션(RoomProvider)이 내려가면 안 된다(#343 리뷰 H-1·M-1). 화면 하나 크기의 조각(라우트 화면, 데스크톱 합주실)과 앱을 감싸는
 * Provider는 runtimeErrors: 'propagate'로 위의 앱 오류 경계(app/AppErrorBoundary)에 넘긴다 — 거기서 "홈으로"까지 준다.
 */
import { Component, lazy, Suspense, useRef, useState, type ComponentType, type ErrorInfo, type ReactElement, type ReactNode } from 'react'
import { LoadFailedNotice } from '../ui/kit/core'

type AnyComponent = ComponentType<object>

export const PRELOAD_FAILED_MESSAGE = '이 화면을 불러오지 못했습니다. 다시 시도하고, 계속되면 앱을 다시 시작해주세요.'
/** 받은 조각이 그리다가 오류를 냈을 때(그 자리에서 잡을 때)의 기본 안내 */
export const PIECE_ERROR_MESSAGE = '이 부분을 그리다가 문제가 생겼습니다. 다시 시도해 주세요.'

/** 안내 글: 받기 실패면 그 조각의 "…불러오지 못했습니다", 실행 오류면 PIECE_ERROR_MESSAGE */
export const preloadErrorText = (kind: PreloadErrorContext['kind'], loadFailed: string): string => (kind === 'runtime' ? PIECE_ERROR_MESSAGE : loadFailed)

/** 받기 실패·실행 오류 안내를 직접 그릴 때 받는 값: 무엇이 잘못됐는지, 다시 시도와, 그 조각에 넘기려던 props(닫기 같은 동작을 꺼내 쓴다) */
export interface PreloadErrorContext {
  /** load = 받지 못했다("불러오지 못했습니다"), runtime = 받은 조각이 그리다가 오류를 냈다(그 자리에서 잡을 때, PIECE_ERROR_MESSAGE) */
  kind: 'load' | 'runtime'
  retry: () => void
  /** 이 조각을 받는 데 거듭(두 번 이상 잇달아, 조용한 미리 받기 포함) 실패했다 — 다시 시도로 안 될 수 있으니 새로고침을 준다 */
  repeated: boolean
  props: object
}

/** 지연 조각을 받지 못했다(JS·안쪽 묶음·CSS) — 이 경계가 잡는 오류. 그 밖의 오류(조각의 실행 오류)는 위의 경계로 올라간다 */
export class ModuleLoadError extends Error {
  /** 받기가 거절된 원래 오류 */
  readonly cause: unknown
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'ModuleLoadError'
    this.cause = cause
  }
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** 포커스가 가 있는 요소(없거나 body면 null) */
function focusedElement(): HTMLElement | null {
  const el = typeof document === 'undefined' ? null : document.activeElement
  return el instanceof HTMLElement && el !== document.body ? el : null
}

/** 실행 오류를 그 자리에서 잡을지(기본), 위 경계로 넘길지 */
export type RuntimeErrorMode = 'contain' | 'propagate'

interface LoadBoundaryProps {
  name: string
  onRetry: () => void
  onFailed?: () => void
  /** 받기 실패 안내 */
  fallback?: () => ReactNode
  runtimeErrors: RuntimeErrorMode
  /** 실행 오류 안내(contain일 때) */
  runtimeFallback: () => ReactNode
  children: ReactNode
}

/** 지연 조각 하나의 받기 실패(와, contain이면 실행 오류)를 그 자리에서 잡는 경계 */
class LoadBoundary extends Component<LoadBoundaryProps, { failed: boolean; runtimeError: { error: unknown } | null }> {
  state: { failed: boolean; runtimeError: { error: unknown } | null } = { failed: false, runtimeError: null }

  // 받기 실패와 실행 오류를 나눠 둔다. propagate면 실행 오류를 다음 그리기에서 다시 던져 바깥 경계로 넘긴다(P2-39 ②)
  static getDerivedStateFromError(error: unknown) {
    return error instanceof ModuleLoadError ? { failed: true, runtimeError: null } : { failed: false, runtimeError: { error } }
  }

  // 바깥 Suspense를 쓰는 화면(라우트)은 경계가 이미 실패한 채로 붙는다 — 그때는 componentDidUpdate가 돌지 않는다(#278 재리뷰 N-1)
  componentDidMount(): void {
    if (this.state.failed) this.props.onFailed?.()
  }

  componentDidUpdate(_: unknown, prev: { failed: boolean }): void {
    if (this.state.failed && !prev.failed) this.props.onFailed?.()
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (error instanceof ModuleLoadError) console.error(`[preloadable] ${this.props.name} 불러오기 실패:`, error, info.componentStack)
    // 넘기는 오류는 바깥 경계가 기록한다
    else if (this.props.runtimeErrors === 'contain') console.error(`[preloadable] ${this.props.name} 실행 오류:`, error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.runtimeError) {
      if (this.props.runtimeErrors === 'propagate') throw this.state.runtimeError.error
      return this.props.runtimeFallback()
    }
    if (!this.state.failed) return this.props.children
    if (this.props.fallback) return this.props.fallback()
    return <LoadFailedNotice onRetry={this.props.onRetry}>{PRELOAD_FAILED_MESSAGE}</LoadFailedNotice>
  }
}

export function preloadableModule<M extends Record<string, unknown>>(load: () => Promise<M>) {
  let mod: M | null = null
  let loading: Promise<M> | null = null
  /** 잇달아 실패한 횟수 */
  let failures = 0

  /** 모듈을 받는다(한 번). 실패하면 다음 호출이 다시 시도한다 */
  const preload = (): Promise<M> => {
    loading ??= load().then(
      (m) => (mod = m),
      (err) => {
        loading = null
        failures += 1
        throw err
      },
    )
    return loading
  }

  /** 모듈의 name 컴포넌트를 그리는 컴포넌트. 받아 두었으면 바로, 아니면 지연 로드(실패하면 그 자리에 안내 + 다시 시도) */
  function component<K extends keyof M & string>(
    name: K,
    options?: {
      /** 받기 실패와(contain이면) 실행 오류의 안내 — 자리·닫기는 같고 글만 kind로 고른다(preloadErrorText). 없으면 기본 안내(실행 오류: props에 onClose가 있으면 닫기도) */
      renderError?: (ctx: PreloadErrorContext) => ReactNode
      /** 기본 contain(그 자리에서 잡는다). 화면 하나 크기의 조각·앱을 감싸는 Provider는 propagate(위의 앱 오류 경계로) */
      runtimeErrors?: RuntimeErrorMode
      fallback?: ReactNode
      /** false면 자기 Suspense를 두지 않고 바깥 것을 쓴다 — 라우트 화면: 이동하는 동안 앞 화면을 그대로 둔다(transition) */
      suspense?: boolean
    },
  ): M[K] {
    const makeLazy = () =>
      lazy(() =>
        preload().then(
          (m) => ({ default: m[name] as AnyComponent }),
          (err: unknown) => {
            throw new ModuleLoadError(err)
          },
        ),
      )
    /**
     * 처음 시도의 lazy는 이 컴포넌트의 인스턴스들이 같이 쓴다. 아직 한 번도 붙지 않은 인스턴스(바깥 Suspense를 쓰는 라우트 화면이
     * transition 중일 때)는 다시 그릴 때마다 상태가 새로 만들어지므로, 인스턴스마다 만들면 받기를 끝없이 새로 시작한다.
     * 실패가 화면에 붙으면 버린다 — 다음에 새로 그리는 인스턴스는 다시 받는다
     */
    let firstAttempt: ReturnType<typeof makeLazy> | null = null
    const runtimeErrors = options?.runtimeErrors ?? 'contain'
    const runtimeFallback = (retry: () => void, props: object) => () => {
      if (options?.renderError) return options.renderError({ kind: 'runtime', retry, repeated: false, props })
      const onClose = (props as { onClose?: unknown }).onClose
      return (
        <LoadFailedNotice onRetry={retry} onClose={typeof onClose === 'function' ? (onClose as () => void) : undefined}>
          {PIECE_ERROR_MESSAGE}
        </LoadFailedNotice>
      )
    }

    function Preloadable(props: object): ReactElement {
      // 처음 그릴 때 정한 방식을 끝까지 쓴다(L-1). 받아 두었으면 그 컴포넌트, 아니면 이 인스턴스의 lazy
      const [loaded] = useState(() => (mod?.[name] as AnyComponent | undefined) ?? null)
      const [attempt, setAttempt] = useState(() => (loaded ? null : { key: 0, Lazy: (firstAttempt ??= makeLazy()) }))
      // 받아 둔 조각이 실행 오류를 낸 뒤 다시 시도한 횟수(경계를 key로 새로 붙인다)
      const [loadedRun, setLoadedRun] = useState(0)
      // 이 조각을 연 요소(처음 그릴 때 포커스가 있던 곳)와, 다시 시도한 뒤의 자리
      const [opener] = useState(focusedElement)
      const wrapRef = useRef<HTMLSpanElement>(null)
      if (loaded) {
        const Loaded = loaded
        const rerun = () => setLoadedRun((n) => n + 1)
        // 처음부터 경계 안에 그린다(도중에 감싸면 리마운트 — L-1). 받기는 끝났으므로 실행 오류만 온다
        return (
          <LoadBoundary key={loadedRun} name={name} onRetry={rerun} runtimeErrors={runtimeErrors} runtimeFallback={runtimeFallback(rerun, props)}>
            <Loaded {...props} />
          </LoadBoundary>
        )
      }
      const { key, Lazy } = attempt!
      // 다시 시도: 거절을 기억한 lazy를 버리고 새로 만든다(경계도 key로 새로). 누른 버튼은 곧 사라지므로 포커스를 연 요소로 돌린다
      const retry = () => {
        if (opener?.isConnected) opener.focus({ preventScroll: true })
        setAttempt({ key: key + 1, Lazy: makeLazy() })
      }
      /** 다시 시도한 뒤 자리 안의 첫 버튼으로 포커스를 옮긴다(force가 아니면 포커스를 잃었을 때만) */
      const focusInside = (force: boolean) => {
        if (!force && focusedElement()?.isConnected) return
        wrapRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true })
      }
      const body = (
        <>
          <Lazy {...props} />
          {key > 0 && <OnMount run={() => focusInside(false)} />}
        </>
      )
      const content = (
        <LoadBoundary
          key={key}
          name={name}
          onRetry={retry}
          onFailed={() => {
            if (Lazy === firstAttempt) firstAttempt = null
            // 감싸는 자리와 경계가 같이 붙으면(라우트 화면) 자리의 ref가 경계보다 늦게 붙는다 — 커밋이 끝난 뒤 옮긴다
            if (key > 0) queueMicrotask(() => focusInside(true))
          }}
          fallback={options?.renderError && (() => options.renderError!({ kind: 'load', retry, repeated: failures > 1, props }))}
          runtimeErrors={runtimeErrors}
          runtimeFallback={runtimeFallback(retry, props)}
        >
          {options?.suspense === false ? body : <Suspense fallback={options?.fallback ?? null}>{body}</Suspense>}
        </LoadBoundary>
      )
      // 다시 시도한 뒤에만 자리를 감싼다(포커스를 옮길 곳을 찾으려고) — 처음 그리기의 DOM은 그대로다
      return key > 0 ? (
        <span ref={wrapRef} style={{ display: 'contents' }}>
          {content}
        </span>
      ) : (
        content
      )
    }
    Preloadable.displayName = `Preloadable(${name})`
    return Preloadable as unknown as M[K]
  }

  return { preload, component, isLoaded: () => mod !== null }
}

/** 붙을 때 한 번 run을 부른다(Suspense 안에서 조각과 함께 붙는다 — 조각이 그려졌다는 뜻) */
class OnMount extends Component<{ run: () => void }> {
  componentDidMount(): void {
    this.props.run()
  }

  render(): null {
    return null
  }
}
