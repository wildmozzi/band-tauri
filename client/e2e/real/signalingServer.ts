/**
 * 실제 시그널링 서버 프로세스 띄우기·죽이기(real-viewer.e2e.ts). 서버 쪽 진입점은 `server/test/e2e/signalingProcess.ts` —
 * 운영과 같은 `initializeWebSocket` + `signaling/*`이고, 토큰 검증·방 정보만 시험 값이다(그 파일 머리말).
 * 브라우저의 `ws://signaling.e2e.test`는 Chromium 실행 인자(`--host-resolver-rules`)로 이 프로세스의 127.0.0.1:port에 닿는다.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { findFreePortSync } from '../port'

const SERVER_DIR = fileURLToPath(new URL('../../../server', import.meta.url))
const START_TIMEOUT_MS = 30_000
/** 포트가 아직 풀리지 않았을 때(직전에 죽인 프로세스) 다시 띄워 보는 횟수 */
const PORT_RETRIES = 5

class PortInUseError extends Error {}

/** 서버가 DB 대신 읽는 방 정보(server `RoomMeta`의 일부) */
export interface RealRoomMeta {
  hostId: string | null
  freeJoin: boolean
  maxParticipants?: number
}

export class RealSignalingServer {
  /** 재시작해도 같은 포트를 쓴다(브라우저의 주소 → 포트 맞춤이 실행 인자라 바꿀 수 없다) */
  readonly port = findFreePortSync()
  readonly url = `ws://127.0.0.1:${this.port}`
  private child: ChildProcess | null = null
  private readonly lines: string[] = []

  constructor(private readonly config: { rooms: Record<string, RealRoomMeta>; userIds: string[] }) {}

  /** 프로세스를 띄우고 `READY`를 기다린다. 포트가 아직 풀리지 않았으면(직전에 죽인 프로세스) 몇 번 다시 띄운다 — 끝내 안 되면 EADDRINUSE라고 알린다 */
  async start(): Promise<void> {
    if (this.child) throw new Error('시그널링 서버가 이미 떠 있다')
    // 다시 띄우는 것은 포트가 아직 쓰이는 경우(EADDRINUSE)뿐이다 — 다른 실패(설정·코드 오류)는 바로 알린다
    for (let attempt = 1; ; attempt++) {
      try {
        await this.spawnOnce()
        return
      } catch (err) {
        if (!(err instanceof PortInUseError)) throw err
        if (attempt >= PORT_RETRIES) {
          throw new Error(`시그널링 서버 포트 ${this.port}이 ${PORT_RETRIES}번 내리 쓰이는 중이다(EADDRINUSE) — 앞서 띄운 서버가 남았거나 다른 프로그램이 그 포트를 잡았다\n${this.output()}`, { cause: err })
        }
        await new Promise((r) => setTimeout(r, 300))
      }
    }
  }

  private spawnOnce(): Promise<void> {
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/e2e/signalingProcess.ts'], {
      cwd: SERVER_DIR,
      env: { ...process.env, E2E_SIGNALING_CONFIG: JSON.stringify({ port: this.port, ...this.config }) },
      // 표준 입력은 파이프로 쥐고만 있는다: 이 프로세스가 (강제로라도) 사라지면 닫혀 서버가 스스로 끝난다
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let own = ''
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err) {
          child.kill('SIGKILL')
          reject(err)
        } else {
          this.child = child
          resolve()
        }
      }
      const timer = setTimeout(() => finish(new Error(`시그널링 서버가 ${START_TIMEOUT_MS} ms 안에 뜨지 않았다\n${this.output()}`)), START_TIMEOUT_MS)
      const onData = (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        this.lines.push(text)
        own += text
        if (text.includes(`READY ${this.port}`)) finish()
      }
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.once('error', (err) => finish(err))
      child.once('exit', (code, signal) => {
        if (this.child === child) this.child = null
        if (own.includes('LISTEN-ERROR EADDRINUSE')) finish(new PortInUseError(`포트 ${this.port}이 쓰이는 중이다(EADDRINUSE)`))
        else finish(new Error(`시그널링 서버가 뜨다 끝났다(code ${String(code)}, signal ${String(signal)})\n${this.output()}`))
      })
    })
  }

  /** 프로세스를 그 자리에서 죽인다(정리 없이 — 연결은 닫힘 프레임 없이 끊긴다). 끝날 때까지 기다린다 */
  async kill(): Promise<void> {
    const child = this.child
    if (!child) return
    this.child = null
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.kill('SIGKILL')
    })
  }

  /** 서버 프로세스가 쓴 로그(실패 진단용) */
  output(): string {
    return this.lines.join('')
  }
}
