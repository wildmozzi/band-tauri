/**
 * 시험 프로세스(Node)에서 실제 시그널링 서버에 직접 붙는 연결(real-viewer.e2e.ts): 원격 연주자 흉내와 신원을 속이는 공격자.
 * 브라우저 화면 없이 서버가 받는 그대로의 메시지를 보낸다 — 앱이 보내지 않는 필드(`userId`·`isHost`·`from`)도 실을 수 있다.
 */
export type SignalMessage = Record<string, unknown> & { type: string }

export class SignalBot {
  readonly inbox: SignalMessage[] = []
  id = ''
  closeCode: number | null = null
  private waiters: (() => void)[] = []

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (e) => {
      this.inbox.push(JSON.parse(String(e.data)) as SignalMessage)
      this.wake()
    })
    ws.addEventListener('close', (e) => {
      this.closeCode = e.code
      this.wake()
    })
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w()
  }

  /** 붙어서 `welcome`(서버가 준 clientId)까지 받는다 */
  static async connect(url: string): Promise<SignalBot> {
    const ws = new WebSocket(url)
    const bot = new SignalBot(ws)
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', () => reject(new Error(`시그널링 서버에 붙지 못했다: ${url}`)), { once: true })
    })
    bot.id = String((await bot.waitFor((m) => m.type === 'welcome')).clientId)
    return bot
  }

  send(message: SignalMessage): void {
    this.ws.send(JSON.stringify(message))
  }

  has(pred: (m: SignalMessage) => boolean): boolean {
    return this.inbox.some(pred)
  }

  /** 조건에 맞는 메시지가 올 때까지(이미 와 있으면 바로). 시간 안에 없으면 받은 종류 목록과 함께 실패한다 */
  async waitFor(pred: (m: SignalMessage) => boolean, timeoutMs = 10_000): Promise<SignalMessage> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = this.inbox.find(pred)
      if (found) return found
      const left = deadline - Date.now()
      if (left <= 0 || this.closeCode !== null) {
        throw new Error(`기다린 메시지가 오지 않았다(닫힘 ${String(this.closeCode)}). 받은 것: ${this.inbox.map((m) => (m.type === 'error' ? `error:${String(m.code)}` : m.type)).join(', ')}`)
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  /**
   * 서버가 이 연결의 앞선 메시지를 모두 처리했음을 확인한다: 연결마다 메시지를 차례로 처리하므로(순차 체인) `ping`의 `pong`이 오면
   * 그 앞에 보낸 것은 끝났다 — "오지 않아야 하는 것"을 고정 대기 없이 본다
   */
  async settled(): Promise<void> {
    const before = this.inbox.filter((m) => m.type === 'pong').length
    this.send({ type: 'ping' })
    await this.waitFor(() => this.inbox.filter((m) => m.type === 'pong').length > before)
  }

  /** 토큰으로 인증(없으면 익명)하고 방에 들어가 `room-state`까지 받는다. `extra`는 join에 덧붙일 필드(속이는 신원 등) */
  async join(roomId: string, nickname: string, token: string | null, extra: Record<string, unknown> = {}): Promise<SignalMessage> {
    this.send(token ? { type: 'auth', accessToken: token } : { type: 'auth' })
    const auth = await this.waitFor((m) => m.type === 'auth-result')
    if (Boolean(auth.authenticated) !== Boolean(token)) throw new Error(`인증 결과가 기대와 다르다: ${JSON.stringify(auth)}`)
    this.send({ type: 'join', roomId, nickname, ...extra })
    return this.waitFor((m) => m.type === 'room-state')
  }

  close(): void {
    this.ws.close(1000)
  }
}
