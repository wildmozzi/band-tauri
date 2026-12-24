// @vitest-environment jsdom
// 미리 받아 둘 수 있는 지연 모듈 컴포넌트(웹 첫 묶음 축소: 연주자 전용 UI)
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Component, startTransition, Suspense, useEffect, useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModuleLoadError, PIECE_ERROR_MESSAGE, PRELOAD_FAILED_MESSAGE, preloadableModule } from './preloadable'

const Hello = ({ name }: { name: string }) => <p>안녕 {name}</p>

describe('preloadableModule', () => {
  it('받아 둔 모듈의 컴포넌트는 첫 그리기에 바로 그린다(Suspense 폴백 없음)', async () => {
    const load = vi.fn(async () => ({ Hello }))
    const m = preloadableModule(load)
    const Comp = m.component('Hello')
    await m.preload()
    expect(m.isLoaded()).toBe(true)
    render(<Comp name="연주자" />)
    // await 없이 바로 보인다
    expect(screen.getByText('안녕 연주자')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('받아 두지 않았으면 그릴 때 받아 그린다(한 번만 받는다)', async () => {
    const load = vi.fn(async () => ({ Hello }))
    const m = preloadableModule(load)
    const Comp = m.component('Hello')
    render(<><Comp name="A" /><Comp name="B" /></>)
    expect(screen.queryByText('안녕 A')).toBeNull()
    expect(await screen.findByText('안녕 A')).toBeTruthy()
    expect(screen.getByText('안녕 B')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('받기에 실패하면 다음 preload가 다시 시도한다', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('청크 없음')).mockResolvedValue({ Hello })
    const m = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>)
    await expect(m.preload()).rejects.toThrow('청크 없음')
    expect(m.isLoaded()).toBe(false)
    await act(async () => {
      await m.preload()
    })
    expect(m.isLoaded()).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('preloadableModule — 받기 실패·다시 시도 (#221 리뷰 M-1)', () => {
  afterEach(() => cleanup())

  it('preload 없이 그렸는데 받기에 실패하면 그 조각만 안내로 바뀌고 나머지 트리는 살아 있다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValue(new Error('청크 없음'))
    const m = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>)
    const Comp = m.component('Hello')
    render(<div><p>옆 화면</p><Comp name="A" /></div>)
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining(PRELOAD_FAILED_MESSAGE))
    expect(screen.getByText('옆 화면')).toBeTruthy()
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy()
    error.mockRestore()
  })

  it('다시 시도는 거절을 기억하지 않고 새로 받아 그린다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValueOnce(new Error('청크 없음')).mockResolvedValue({ Hello })
    const m = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>)
    const Comp = m.component('Hello')
    render(<Comp name="B" />)
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('안녕 B')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  it('거듭 실패하면 안내에 repeated로 알린다(조용한 미리 받기도 센다). 한 번 받으면 처음부터 센다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = true
    const load = vi.fn(async () => {
      if (fail) throw new Error('청크 없음')
      return { Hello }
    })
    const m = preloadableModule(load)
    const Comp = m.component('Hello', { renderError: ({ retry, repeated }) => <button onClick={retry}>{repeated ? '거듭' : '처음'}</button> })
    const first = render(<Comp name="A" />)
    fireEvent.click(await screen.findByText('처음'))
    expect(await screen.findByText('거듭')).toBeTruthy()
    first.unmount()

    // 새로 열어도 이어서 센다
    const second = render(<Comp name="B" />)
    fireEvent.click(await screen.findByText('거듭'))
    await screen.findByText('거듭')
    expect(load).toHaveBeenCalledTimes(4)
    fail = false
    fireEvent.click(screen.getByText('거듭'))
    expect(await screen.findByText('안녕 B')).toBeTruthy()
    second.unmount()
    error.mockRestore()
  })

  it('조용한 미리 받기가 실패한 뒤 그릴 때 또 실패하면 처음부터 repeated다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const m = preloadableModule<{ Hello: typeof Hello }>(async () => {
      throw new Error('청크 없음')
    })
    await m.preload().catch(() => {})
    const Comp = m.component('Hello', { renderError: ({ repeated }) => <p>{repeated ? '거듭' : '처음'}</p> })
    render(<Comp name="A" />)
    expect(await screen.findByText('거듭')).toBeTruthy()
    error.mockRestore()
  })

  it('지연으로 그린 인스턴스는 받은 뒤 부모가 다시 그려도 리마운트되지 않는다(지역 상태 유지, 리뷰 L-1)', async () => {
    let mounts = 0
    function Counter() {
      const [n, setN] = useState(0)
      useEffect(() => {
        mounts++
      }, [])
      return <button onClick={() => setN(n + 1)}>눌림 {n}</button>
    }
    const m = preloadableModule(async () => ({ Counter }))
    const Comp = m.component('Counter')
    const { rerender } = render(<div data-tick="0"><Comp /></div>)
    fireEvent.click(await screen.findByText('눌림 0'))
    expect(screen.getByText('눌림 1')).toBeTruthy()
    expect(m.isLoaded()).toBe(true)
    rerender(<div data-tick="1"><Comp /></div>)
    rerender(<div data-tick="2"><Comp /></div>)
    expect(screen.getByText('눌림 1')).toBeTruthy()
    expect(mounts).toBe(1)
  })
})

describe('preloadableModule — 다시 시도 뒤 포커스 (#278 리뷰 L-2)', () => {
  afterEach(() => cleanup())
  const Tool = () => <button type="button">도구</button>

  it('또 실패하면 새 안내의 다시 시도 버튼으로 간다(body로 빠지지 않는다)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValue(new Error('청크 없음'))
    const Comp = preloadableModule(load as () => Promise<{ Tool: typeof Tool }>).component('Tool')
    render(<Comp />)
    const first = await screen.findByRole('button', { name: '다시 시도' })
    first.focus()
    fireEvent.click(first)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    const again = await screen.findByRole('button', { name: '다시 시도' })
    expect(again).not.toBe(first)
    await vi.waitFor(() => expect(document.activeElement).toBe(again))
    error.mockRestore()
  })

  it('다시 시도로 열린 조각이 포커스를 가져가지 않으면 조각의 첫 버튼으로 간다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValueOnce(new Error('청크 없음')).mockResolvedValue({ Tool })
    const Comp = preloadableModule(load as () => Promise<{ Tool: typeof Tool }>).component('Tool')
    render(<Comp />)
    const retry = await screen.findByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    const tool = await screen.findByRole('button', { name: '도구' })
    await vi.waitFor(() => expect(document.activeElement).toBe(tool))
    error.mockRestore()
  })

  it('다시 시도하면 조각을 연 요소로 포커스를 돌려, 열린 대화상자가 닫힐 때 그리로 돌아갈 수 있게 한다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValueOnce(new Error('청크 없음')).mockResolvedValue({ Hello })
    const Comp = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>).component('Hello')
    function Opener() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            열기
          </button>
          {open && <Comp name="C" />}
        </>
      )
    }
    render(<Opener />)
    const opener = screen.getByRole('button', { name: '열기' })
    opener.focus()
    fireEvent.click(opener)
    const retry = await screen.findByRole('button', { name: '다시 시도' })
    retry.focus()
    fireEvent.click(retry)
    // 받는 동안(조각이 붙기 전)에 이미 연 버튼에 있다 — 대화상자는 열릴 때의 포커스를 기억했다가 닫을 때 돌려준다(useModalFocus)
    expect(document.activeElement).toBe(opener)
    expect(await screen.findByText('안녕 C')).toBeTruthy()
    expect(document.activeElement).toBe(opener)
    error.mockRestore()
  })
})

describe('preloadableModule — 바깥 Suspense를 쓰는 라우트 화면(suspense: false)', () => {
  afterEach(() => cleanup())

  function Router({ Screen }: { Screen: React.ComponentType<{ name: string }> }) {
    const [on, setOn] = useState(false)
    return (
      <Suspense fallback={null}>
        <button type="button" onClick={() => startTransition(() => setOn(true))}>
          가기
        </button>
        <button type="button" onClick={() => startTransition(() => setOn(false))}>
          나가기
        </button>
        {on ? <Screen name="X" /> : <p>앞 화면</p>}
      </Suspense>
    )
  }

  it('이동하는 동안 받기에 실패해도 한 번만 받고 그 자리에 안내를 붙인다(받기를 끝없이 새로 시작하지 않는다)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValue(new Error('청크 없음'))
    const Screen = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>).component('Hello', {
      suspense: false,
      renderError: ({ retry }) => (
        <button type="button" onClick={retry}>
          화면 다시 시도
        </button>
      ),
    })
    render(<Router Screen={Screen} />)
    fireEvent.click(screen.getByRole('button', { name: '가기' }))
    expect(await screen.findByRole('button', { name: '화면 다시 시도' })).toBeTruthy()
    await new Promise((r) => setTimeout(r, 50))
    expect(load).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('이동하는 동안에는 앞 화면을 그대로 두고, 받으면 바꾼다', async () => {
    let resolve: (m: { Hello: typeof Hello }) => void = () => {}
    const load = vi.fn(() => new Promise<{ Hello: typeof Hello }>((r) => (resolve = r)))
    const Screen = preloadableModule(load).component('Hello', { suspense: false })
    render(<Router Screen={Screen} />)
    fireEvent.click(screen.getByRole('button', { name: '가기' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText('앞 화면')).toBeTruthy()
    await act(async () => resolve({ Hello }))
    expect(await screen.findByText('안녕 X')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  // #278 재리뷰 N-1: 붙을 때 이미 실패한 경계(바깥 Suspense)는 componentDidUpdate가 돌지 않아 실패한 lazy가 남았다
  it('한 번 실패한 화면을 나갔다 다시 들어오면 새로 받는다(실패를 다시 보이지 않는다)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValueOnce(new Error('청크 없음')).mockResolvedValue({ Hello })
    const Screen = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>).component('Hello', {
      suspense: false,
      renderError: () => <p role="alert">화면 실패</p>,
    })
    render(<Router Screen={Screen} />)
    fireEvent.click(screen.getByRole('button', { name: '가기' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '나가기' }))
    expect(await screen.findByText('앞 화면')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '가기' }))
    expect(await screen.findByText('안녕 X')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(load).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })
  it('라우트 화면에서도 다시 시도가 또 실패하면 새 안내의 다시 시도로 포커스가 간다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const load = vi.fn().mockRejectedValue(new Error('청크 없음'))
    const Screen = preloadableModule(load as () => Promise<{ Hello: typeof Hello }>).component('Hello', {
      suspense: false,
      renderError: ({ retry }) => (
        <button type="button" onClick={retry}>
          화면 다시 시도
        </button>
      ),
    })
    render(<Router Screen={Screen} />)
    fireEvent.click(screen.getByRole('button', { name: '가기' }))
    const first = await screen.findByRole('button', { name: '화면 다시 시도' })
    first.focus()
    fireEvent.click(first)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '화면 다시 시도' })))
    expect(document.activeElement).not.toBe(first)
    error.mockRestore()
  })
})


describe('preloadableModule — 받은 조각의 실행 오류 (P2-39 ②, #343 리뷰 H-1·M-1)', () => {
  afterEach(() => cleanup())

  /** 바깥 경계: 받은 오류를 글로 보인다 */
  class Outer extends Component<{ children: ReactNode }, { error: unknown }> {
    state = { error: null as unknown }
    static getDerivedStateFromError(error: unknown) {
      return { error }
    }
    render() {
      return this.state.error ? <p>바깥 경계: {String((this.state.error as Error).message)}</p> : this.props.children
    }
  }

  let broken = true
  const Broken = ({ onClose }: { onClose?: () => void }): ReactNode => {
    if (broken) throw new Error('그리기 오류')
    return <p>회복한 조각 {onClose ? '(닫기 있음)' : ''}</p>
  }
  afterEach(() => {
    broken = true
  })

  it.each([
    ['받아 둔 조각', true],
    ['지연으로 받은 조각', false],
  ])('%s의 실행 오류는 기본으로 그 자리에서 잡는다 — 받기 실패 문구가 아니고, 옆 트리·바깥 경계는 그대로, 다시 시도로 회복', async (_, preloaded) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const m = preloadableModule(async () => ({ Broken }))
    if (preloaded) await m.preload()
    const Comp = m.component('Broken')
    const onClose = vi.fn()
    render(
      <Outer>
        <p>옆 화면</p>
        <Suspense fallback={null}>
          <Comp onClose={onClose} />
        </Suspense>
      </Outer>,
    )
    expect((await screen.findByRole('alert')).textContent).toContain(PIECE_ERROR_MESSAGE)
    expect(screen.queryByText(PRELOAD_FAILED_MESSAGE)).toBeNull()
    expect(screen.queryByText(/바깥 경계/)).toBeNull()
    expect(screen.getByText('옆 화면')).toBeTruthy()
    expect(error.mock.calls.some((args: unknown[]) => String(args[0]) === '[preloadable] Broken 실행 오류:')).toBe(true)
    // 대화상자처럼 onClose가 있으면 닫기도 준다
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    broken = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('회복한 조각 (닫기 있음)')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    error.mockRestore()
  })

  it('renderError가 있으면 실행 오류도 그 자리·모양으로 그리고 kind로 알린다(받기 실패는 kind: load)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const kinds: string[] = []
    const renderError = ({ kind }: { kind: string }) => (kinds.push(kind), <p role="alert">안내: {kind}</p>)
    const ok = preloadableModule(async () => ({ Broken }))
    const Comp = ok.component('Broken', { renderError })
    const { unmount } = render(<Comp />)
    expect((await screen.findByRole('alert')).textContent).toBe('안내: runtime')
    unmount()
    const failing = preloadableModule<{ Broken: typeof Broken }>(() => Promise.reject(new Error('청크 없음')))
    const Failing = failing.component('Broken', { renderError })
    render(<Failing />)
    expect((await screen.findByRole('alert')).textContent).toBe('안내: load')
    expect(new Set(kinds)).toEqual(new Set(['runtime', 'load']))
    error.mockRestore()
  })

  it.each([
    ['받아 둔 조각', true],
    ['지연으로 받은 조각', false],
  ])("runtimeErrors: 'propagate'면 %s의 실행 오류를 바깥 경계로 넘긴다(화면 하나 크기·앱을 감싸는 Provider)", async (_, preloaded) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const m = preloadableModule(async () => ({ Broken }))
    if (preloaded) await m.preload()
    const Comp = m.component('Broken', { renderError: () => <p role="alert">받기 실패 안내</p>, runtimeErrors: 'propagate' })
    render(
      <Outer>
        <Suspense fallback={null}>
          <Comp />
        </Suspense>
      </Outer>,
    )
    expect(await screen.findByText('바깥 경계: 그리기 오류')).toBeTruthy()
    expect(screen.queryByText('받기 실패 안내')).toBeNull()
    expect(error.mock.calls.some((args: unknown[]) => String(args[0]).startsWith('[preloadable]'))).toBe(false)
    error.mockRestore()
  })

  it('받기 실패는 ModuleLoadError로 그 자리에서 잡고 바깥 경계로 올리지 않는다(propagate여도)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const m = preloadableModule<{ Broken: typeof Broken }>(() => Promise.reject(new Error('청크 없음')))
    const Comp = m.component('Broken', { runtimeErrors: 'propagate' })
    render(
      <Outer>
        <Comp />
      </Outer>,
    )
    expect(await screen.findByText(PRELOAD_FAILED_MESSAGE)).toBeTruthy()
    expect(screen.queryByText(/바깥 경계/)).toBeNull()
    const logged = error.mock.calls.find((args: unknown[]) => String(args[0]).startsWith('[preloadable]'))
    expect(logged?.[1]).toBeInstanceOf(ModuleLoadError)
    expect((logged?.[1] as Error).message).toBe('청크 없음')
    error.mockRestore()
  })
})
