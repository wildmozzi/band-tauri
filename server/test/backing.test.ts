/**
 * 합주실 음원 함께 재생 — 서버 쪽 (P2-38 S1). 설계: docs/overhaul/backing-track-design.md 1·3절.
 *
 * 실제 HTTP + WS 서버를 띄우고 메모리 저장소를 붙여 본다:
 * - HTTP 3개(올리기·기록 고르기·서명 URL)의 권한(방 밖·관람자·엔진 끈 연주자·다른 방)과 입력 검사
 * - 시그널링: 조작 순서(seq)·거부·준비 상태·늦은 입장·기준 엔진 이탈
 * - 저장과 삭제: 교체·내리기·방 비움·시작 청소·매시 청소, 다른 환경 접두사는 건드리지 않음
 * 신원은 토큰(tok:<userId>)뿐이다 — 본문·메시지에 넣은 userId·isHost·from·by는 무시된다.
 */
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocketServer } from 'ws'
import { createApp, type AppOptions } from '../src/app'
import { BACKING_MAX_UPLOAD_BYTES } from '../src/lib/backingOgg'
import { newRoomTracksBootId, resolveRoomTracksEnv } from '../src/lib/roomTracksEnv'
import { RepositoryError } from '../src/repositories/errors'
import type { StemSeparationRow } from '../src/repositories/stemSeparationRepository'
import { BACKING_MAX_CONCURRENT_UPLOADS, BACKING_ORPHAN_AGE_MS, backingTitle, createBackingTrackService, scheduleBackingSweeps } from '../src/services/backingTrackService'
import { createStorageAdapter } from '../src/storage/config'
import { wsBacking, type BackingGate, type RoomMeta } from '../src/services/wsService'
import type { StorageAdapter } from '../src/storage/types'
import { memoryStorage } from './fakes/memoryStorage'
import { authJoin, bearer, engineKey, sleep, testVerifier, waitFor, type TestClient } from './helpers'
import { wsHarness } from './wsHarness'

const FIXTURES = join(__dirname, '..', '..', 'fixtures', 'backing-ogg')
const fixture = (file: string) => readFileSync(join(FIXTURES, ...file.split('/')))
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as { fixtures: { file: string; frames?: number }[] }
const framesOf = (file: string) => manifest.fixtures.find(f => f.file === file)!.frames!

const OK = 'ok/app-stereo.ogg'
const OK2 = 'ok/ffmpeg-stereo.ogg'
const ROOM = '11111111-1111-4111-8111-111111111111'
const ROOM2 = '22222222-2222-4222-8222-222222222222'
const ROOM3 = '33333333-3333-4333-8333-333333333333'
const NO_ROOM = '99999999-9999-4999-8999-999999999999'
const ROOMS: Record<string, RoomMeta> = {
  [ROOM]: { hostId: 'host', freeJoin: true }, [ROOM2]: { hostId: 'host2', freeJoin: true }, [ROOM3]: { hostId: 'host3', freeJoin: true },
}
const ENV = 'test-env'

const harness = wsHarness() // 서버·연결은 after()에서 하네스가 닫는다
const tempDirs: string[] = []

after(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

const SEP_OWN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SEP_OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SEP_EXPIRED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SEP_PENDING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SEP_WAV = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const SEP_LONG = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const SEP_LEGACY = 'abababab-abab-4bab-8bab-abababababab'
const SEP_MISSING = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd'
const LEGACY_URL = (folder: string, name: string) => `https://proj.supabase.co/storage/v1/object/public/audio-stems/${folder}/${name}.ogg`

function row(id: string, userId: string, over: Partial<StemSeparationRow> = {}): StemSeparationRow {
  const folder = `${userId}/${id}`
  return {
    id, user_id: userId, original_filename: `song-${id.slice(0, 4)}.mp3`, original_file_size: 1, storage_folder: folder,
    vocals_url: `storage://audio-stems/${folder}/vocals.ogg`, drums_url: `storage://audio-stems/${folder}/drums.ogg`,
    bass_url: null, piano_url: null, guitar_url: null, other_url: null,
    status: 'completed', expires_at: new Date(Date.now() + 3_600_000).toISOString(), ...over,
  }
}

interface Rig {
  http: string
  ws: string
  gate: BackingGate
  tracks: ReturnType<typeof memoryStorage>
  stems: ReturnType<typeof memoryStorage>
  legacy: ReturnType<typeof memoryStorage>
  rows: Map<string, StemSeparationRow>
  /** true면 stem_separations 조회가 DB 오류로 던진다(연결 끊김·타임아웃) */
  db: { down: boolean }
  service: ReturnType<typeof createBackingTrackService>
  clock: { now: number }
  /** 이 앱의 올리기 임시 폴더(rig마다 따로 — 테스트 파일이 병렬로 돌아도 섞이지 않는다) */
  tempDir: string
}

/** 앱 + WS 서버 하나. `storage: null`이면 room-tracks 저장소가 없는 서버 */
async function rig(opts: { storage?: null; app?: Partial<AppOptions>; bootId?: string; env?: string | null; publicBase?: string; maxConcurrentUploads?: number; tracksAdapter?: StorageAdapter } = {}): Promise<Rig> {
  const tracks = memoryStorage('room-tracks', { publicBase: opts.publicBase })
  const stems = memoryStorage('audio-stems')
  const legacy = memoryStorage('audio-stems', { driver: 'supabase', publicBase: 'https://proj.supabase.co/storage/v1/object/public' })
  const rows = new Map<string, StemSeparationRow>()
  const db = { down: false }
  const clock = { now: Date.now() }
  let wss: WebSocketServer | null = null
  const service = createBackingTrackService({
    gate: () => (wss ? wsBacking(wss) : null),
    storage: opts.storage === null ? null : opts.tracksAdapter ?? tracks.adapter,
    stems: { separations: { findById: async id => { if (db.down) throw new RepositoryError('stem_separations.findById: timeout'); return rows.get(id) ?? null } }, storage: stems.adapter, legacy: legacy.adapter },
    env: opts.env === undefined ? ENV : opts.env,
    bootId: opts.bootId ?? newRoomTracksBootId(),
    maxConcurrentUploads: opts.maxConcurrentUploads,
    now: () => clock.now,
  })
  const tempDir = mkdtempSync(join(tmpdir(), 'band-backing-test-'))
  tempDirs.push(tempDir)
  const app = createApp({
    supabase: null,
    verifyToken: testVerifier, rateLimits: false, imageStorage: null, legacyImageStorage: null, postRepository: null, backingTracks: service, ...opts.app,
    backingTrackLimits: { tempDir, ...opts.app?.backingTrackLimits },
  })
  const listening = await harness.startWsServer({ rooms: ROOMS, deps: { deleteRoomTrack: key => service.deleteObject(key) } }, app)
  wss = listening.wss
  const port = (listening.server.address() as { port: number }).port

  // 기록: 본인 것(스템 2개), 남의 것, 만료, 미완료, WAV, 너무 긺, 예전 공개 URL, 객체 없음
  const put = (r: StemSeparationRow, file: string, names = ['vocals', 'drums'], to = stems) => {
    rows.set(r.id, r)
    for (const n of names) to.objects.set(`${r.storage_folder}/${n}.ogg`, { body: fixture(file) })
  }
  put(row(SEP_OWN, 'alice'), OK)
  put(row(SEP_OTHER, 'mallory'), OK)
  put(row(SEP_EXPIRED, 'alice', { expires_at: new Date(Date.now() - 1000).toISOString() }), OK)
  put(row(SEP_PENDING, 'alice', { status: 'processing' }), OK)
  put(row(SEP_LONG, 'alice'), 'bad/too-long-631s.ogg')
  const wav = row(SEP_WAV, 'alice')
  rows.set(SEP_WAV, { ...wav, drums_url: `storage://audio-stems/${wav.storage_folder}/drums.wav` })
  const leg = row(SEP_LEGACY, 'alice')
  put({ ...leg, vocals_url: LEGACY_URL(leg.storage_folder, 'vocals'), drums_url: LEGACY_URL(leg.storage_folder, 'drums') }, OK2, ['vocals', 'drums'], legacy)
  rows.set(SEP_MISSING, row(SEP_MISSING, 'alice'))

  return { http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}`, gate: wsBacking(wss)!, tracks, stems, legacy, rows, db, service, clock, tempDir }
}

const desc = (seed: number) => ({ ssrc: seed, key: engineKey(seed), candidates: [] })

async function member(r: Rig, user: string | null, roomId = ROOM) {
  const c = await harness.client(r.ws)
  await authJoin(c, user ? `tok:${user}` : null, roomId)
  return c
}

/** 엔진을 켠 연주자: 입장 → 연주 시작 → native-descriptor. 서버가 반영할 때까지 기다린다 */
async function performer(r: Rig, user: string, seed: number, roomId = ROOM) {
  const c = await member(r, user, roomId)
  c.send({ type: 'start-performing', instrument: 'guitar' })
  c.send({ type: 'native-descriptor', descriptor: desc(seed) })
  assert.ok(await waitFor(() => r.gate.canLoad(roomId, user)), `${user} should be an engine-on performer`)
  return c
}

const states = (c: TestClient) => c.inbox.filter(m => m.type === 'backing-state')
const lastState = (c: TestClient) => states(c).at(-1)
const waitSeq = (c: TestClient, seq: number) => c.waitFor(m => m.type === 'backing-state' && m.seq === seq)
const errors = (c: TestClient) => c.inbox.filter(m => m.type === 'error').map(m => m.code)

function upload(r: Rig, user: string | null, roomId: string, data: Buffer | null, fields: Record<string, string> = { title: '연습곡' }, filename = 'x.ogg') {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  if (data) form.append('file', new Blob([new Uint8Array(data)]), filename)
  return fetch(`${r.http}/api/rooms/${roomId}/backing-track/upload`, { method: 'POST', headers: user ? bearer(user) : {}, body: form })
}

const fromStems = (r: Rig, user: string | null, roomId: string, body: unknown) =>
  fetch(`${r.http}/api/rooms/${roomId}/backing-track/from-stems`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(user ? bearer(user) : {}) }, body: JSON.stringify(body),
  })

const urls = (r: Rig, user: string | null, roomId: string, trackId: string) =>
  fetch(`${r.http}/api/rooms/${roomId}/backing-track/${trackId}/urls`, { headers: user ? bearer(user) : {} })

const code = async (res: Response) => ((await res.json()) as { code?: string }).code

/** 곡 하나를 올리고 trackId를 돌려준다 */
async function load(r: Rig, user: string, file = OK, roomId = ROOM): Promise<string> {
  const res = await upload(r, user, roomId, fixture(file))
  assert.equal(res.status, 201)
  return ((await res.json()) as { trackId: string }).trackId
}

describe('backing track — upload (POST /api/rooms/:roomId/backing-track/upload)', () => {
  it('stores the bytes as-is and tells every performer (uploader included), never spectators', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const viewer = await member(r, 'vera')
    const anon = await member(r, null)

    const res = await upload(r, 'alice', ROOM, fixture(OK), { title: '  우리 곡\u0007  ', userId: 'bob', nickname: 'spoof', isHost: 'true' }, '../../evil name.ogg')
    assert.equal(res.status, 201)
    const { trackId } = (await res.json()) as { trackId: string }
    assert.match(trackId, /^[0-9a-f-]{36}$/)

    for (const c of [alice, bob]) {
      assert.ok(await waitSeq(c, 1))
      const s = lastState(c)
      assert.deepEqual(s.track, { trackId, title: '우리 곡', source: 'upload', stems: ['mix'], durationFrames: framesOf(OK) })
      assert.deepEqual(s.transport, { playing: false, posFrames: 0, startUs: null, refPeerId: null })
      assert.deepEqual(s.stemsOn, { mix: true })
      assert.deepEqual(s.ready, {})
      assert.equal(s.by.clientId, alice.id, '조작 주체는 서버가 아는 연결')
      assert.equal(s.by.action, 'load')
      assert.equal(typeof s.by.at, 'number')
      assert.ok(!('origin' in s) && !('playedAtMs' in s), '서버 내부 값은 나가지 않는다')
    }
    const nick = lastState(bob).by.nickname
    assert.ok(nick !== 'spoof' && nick.length > 0, '닉네임은 서버가 아는 값')
    await sleep(60)
    assert.equal(states(viewer).length + states(anon).length, 0, '관람자·익명에게는 보내지 않는다')

    const keys = [...r.tracks.objects.keys()]
    assert.deepEqual(keys, [`${ENV}/${r.service.bootId}/${ROOM}/${trackId}/mix.ogg`], '사용자가 준 파일 이름은 key에 없다')
    assert.ok(r.tracks.objects.get(keys[0])!.body.equals(fixture(OK)), '바이트를 바꾸지 않는다')
    assert.equal(r.tracks.objects.get(keys[0])!.contentType, 'audio/ogg')
  })

  it('rejects everyone who is not an engine-on performer of that room, before reading the body', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    await member(r, 'vera') // 관람자
    const noEngine = await member(r, 'ned')
    noEngine.send({ type: 'start-performing', instrument: 'bass' })
    assert.ok(await waitFor(() => r.gate.isRoomPerformer(ROOM, 'ned')))
    await performer(r, 'olga', 3, ROOM2) // 다른 방의 연주자

    assert.equal((await upload(r, null, ROOM, fixture(OK))).status, 401, '토큰 없음')
    for (const [who, user] of [['방 밖', 'nobody'], ['관람자', 'vera'], ['엔진을 켜지 않은 연주자', 'ned'], ['다른 방의 연주자', 'olga']]) {
      const res = await upload(r, user, ROOM, fixture(OK), { title: 't', userId: 'alice', isHost: 'true', from: 'alice' })
      assert.equal(res.status, 403, who)
      assert.equal(await code(res), 'backing-not-performer', who)
    }
    assert.equal((await upload(r, 'alice', NO_ROOM, fixture(OK))).status, 403, '없는 방')
    assert.equal((await upload(r, 'alice', 'not-a-uuid', fixture(OK))).status, 400)
    assert.equal(r.tracks.objects.size, 0)
    assert.equal(r.gate.current(ROOM), null)
  })

  it('checks the Ogg structure and length, and cuts the body at 20 MB', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const cases: [string, number, string][] = [
      ['bad/not-ogg-mp3.ogg', 415, 'backing-unsupported-format'],
      ['bad/crc-body.ogg', 415, 'backing-unsupported-format'],
      ['bad/second-stream.ogg', 415, 'backing-unsupported-format'],
      ['bad/ffmpeg-voip-silk.ogg', 415, 'backing-unsupported-format'],
      ['bad/too-long-631s.ogg', 413, 'backing-too-long'],
      ['ok/long-600_6s.ogg', 413, 'backing-too-long'], // 엔진은 받지만 서버 한도(10분 + 0.5초)를 넘는다
    ]
    for (const [file, status, want] of cases) {
      const res = await upload(r, 'alice', ROOM, fixture(file))
      assert.equal(res.status, status, file)
      assert.equal(await code(res), want, file)
    }
    assert.equal((await upload(r, 'alice', ROOM, fixture('ok/limit-600_5s.ogg'))).status, 201, '한도에 딱 맞는 곡은 받는다')

    const atLimit = await upload(r, 'alice', ROOM, Buffer.alloc(BACKING_MAX_UPLOAD_BYTES, 1))
    assert.equal(atLimit.status, 415, '20 MB까지는 받아서 검사한다(쓰레기라 형식 오류)')
    const over = await upload(r, 'alice', ROOM, Buffer.alloc(BACKING_MAX_UPLOAD_BYTES + 1, 1))
    assert.equal(over.status, 413)
    assert.equal(await code(over), 'backing-too-large')

    const none = await upload(r, 'alice', ROOM, null)
    assert.equal(none.status, 400)
    assert.equal(await code(none), 'backing-invalid')
    assert.equal(r.tracks.objects.size, 1, '거부된 올리기는 저장하지 않는다')
    assert.equal(states(alice).length, 1)
    // 거부된 뒤에도 방의 올리기 자리가 풀려 있다
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)
  })

  it('allows one upload in progress per room (409) and limits uploads per user per hour', async () => {
    const r = await rig({ app: { backingTrackLimits: { uploadsPerUserPerHour: 2 } } })
    await performer(r, 'alice', 1)
    await performer(r, 'bob', 2)
    assert.equal(r.gate.beginUpload(ROOM), true) // 누군가 올리는 중
    for (let i = 0; i < 3; i++) {
      const busy = await upload(r, 'bob', ROOM, fixture(OK))
      assert.equal(busy.status, 409)
      assert.equal(await code(busy), 'backing-load-busy')
    }
    r.gate.endUpload(ROOM)
    // 남이 올리는 중이라 받은 409는 내 횟수에 들지 않는다: bob은 아직 두 번 올릴 수 있다
    assert.equal((await upload(r, 'bob', ROOM, fixture(OK))).status, 201)

    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)
    assert.equal((await upload(r, 'alice', ROOM, fixture('bad/crc-body.ogg'))).status, 415, '검사에서 떨어진 올리기는 횟수에 든다')
    const third = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(third.status, 429)
    assert.equal(await code(third), 'backing-rate-limited')
    assert.equal((await upload(r, 'bob', ROOM, fixture(OK))).status, 201, '다른 사용자는 따로 센다 — 429가 방의 올리기 자리를 잡고 있지도 않다')
  })

  it('by default only one upload runs on the whole server at a time (503 backing-busy, same message)', async () => {
    assert.equal(BACKING_MAX_CONCURRENT_UPLOADS, 1, '256 MB VM: 저장 단계가 파일 크기의 3~4배를 잡는다')
    const r = await rig()
    await performer(r, 'alice', 1)
    await performer(r, 'olga', 2, ROOM2)
    const releaseA = r.service.beginUpload(ROOM, 'alice')
    const busy = await upload(r, 'olga', ROOM2, fixture(OK))
    assert.equal(busy.status, 503)
    assert.deepEqual(await busy.json(), { success: false, code: 'backing-busy', error: '지금 서버에서 올리는 곡이 많습니다. 잠시 후 다시 시도해 주세요.' })
    assert.equal(r.tracks.objects.size, 0)
    releaseA()
    assert.equal((await upload(r, 'olga', ROOM2, fixture(OK))).status, 201, '자리가 나면 받는다')
    // 두 방이 동시에 올려도 한 번에 하나만 통과하고, 끝난 뒤에는 자리가 풀려 있다
    const both = await Promise.all([upload(r, 'alice', ROOM, fixture(OK)), upload(r, 'olga', ROOM2, fixture(OK))])
    const statuses = both.map(x => x.status).sort()
    assert.ok(statuses.every(x => x === 201 || x === 503) && statuses.includes(201), `${statuses}`)
    for (const [user, room] of [['alice', ROOM], ['olga', ROOM2]]) assert.equal((await upload(r, user, room, fixture(OK))).status, 201)
  })

  it('caps uploads in progress across the whole server at the configured count (here 2, 503 backing-busy)', async () => {
    const r = await rig({ maxConcurrentUploads: 2 })
    await performer(r, 'alice', 1)
    await performer(r, 'olga', 2, ROOM2)
    await performer(r, 'pat', 3, ROOM3)
    // 두 방이 올리는 중(본문을 받는 중이라고 치고 자리만 잡는다)
    const releaseA = r.service.beginUpload(ROOM, 'alice')
    const releaseB = r.service.beginUpload(ROOM2, 'olga')
    const busy = await upload(r, 'pat', ROOM3, fixture(OK))
    assert.equal(busy.status, 503)
    assert.equal(await code(busy), 'backing-busy')
    assert.equal(r.tracks.objects.size, 0)
    assert.equal(r.gate.beginUpload(ROOM3), true, '거부된 요청이 방의 자리를 잡고 있지 않다')
    r.gate.endUpload(ROOM3)
    releaseA()
    assert.equal((await upload(r, 'pat', ROOM3, fixture(OK))).status, 201, '자리가 나면 받는다')
    // 자리는 요청마다 한 번만 풀린다: 같은 방의 다음 올리기가 잡은 자리를 옛 요청이 다시 풀 수 없다
    const releaseA2 = r.service.beginUpload(ROOM, 'alice')
    releaseA()
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 409, '옛 해제를 다시 불러도 새 자리는 그대로')
    releaseA2()
    const still = await upload(r, 'olga', ROOM2, fixture(OK))
    assert.equal(still.status, 409, 'olga의 방은 아직 올리는 중')
    releaseB()
    // 세 방이 동시에 올려도 한 번에 둘까지만 통과하고, 끝난 뒤에는 자리가 전부 풀려 있다
    const all = await Promise.all([upload(r, 'alice', ROOM, fixture(OK)), upload(r, 'olga', ROOM2, fixture(OK)), upload(r, 'pat', ROOM3, fixture(OK))])
    const statuses = all.map(x => x.status).sort()
    assert.ok(statuses.every(x => x === 201 || x === 503) && statuses.filter(x => x === 201).length >= 2, `${statuses}`)
    for (const [user, room] of [['alice', ROOM], ['olga', ROOM2], ['pat', ROOM3]]) assert.equal((await upload(r, user, room, fixture(OK))).status, 201)
  })

  it('validates from the temp file in chunks and never keeps a rejected upload in memory or on disk', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    // 512 KB 조각 경계를 넘는 큰 파일도 판정이 같다: 멀쩡한 곡 뒤에 쓰레기 3 MB → trailing-bytes(415), 저장 호출 없음
    const res = await upload(r, 'alice', ROOM, Buffer.concat([fixture(OK), Buffer.alloc(3 * 1024 * 1024, 7)]))
    assert.equal(res.status, 415)
    assert.ok(!r.tracks.calls.some(c => c.op === 'put'), '검사에서 떨어지면 저장소에 쓰지 않는다')
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)
    await sleep(1200)
    assert.deepEqual(existsSync(r.tempDir) ? readdirSync(r.tempDir) : [], [], '임시 파일이 남지 않는다')
  })

  /** 본문을 다 보내지 않는 raw 요청. 서버가 끊을 때까지 기다린다(시험 쪽은 스스로 닫지 않는다). 소켓 오류(RST)는 실패가 아니다 */
  function slowUpload(r: Rig, trickleMs: number | null): Promise<{ text: string; ms: number }> {
    const { hostname, port, host } = new URL(r.http)
    const started = Date.now()
    return new Promise(resolve => {
      const sock = netConnect(Number(port), hostname)
      let text = ''
      const timer = trickleMs === null ? undefined : setInterval(() => { if (sock.writable) sock.write('x') }, trickleMs)
      const done = () => { clearInterval(timer); resolve({ text, ms: Date.now() - started }) }
      sock.on('data', d => { text += d.toString('latin1') })
      // 서버가 408 뒤 소켓을 끊으면 읽지 않은 본문 때문에 RST가 올 수 있다(Windows에서 ECONNRESET) — 응답을 못 받고 끊긴 것도 정상 결과다
      sock.on('error', () => {})
      sock.on('close', done)
      sock.write([
        `POST /api/rooms/${ROOM}/backing-track/upload HTTP/1.1`, `Host: ${host}`, 'Authorization: Bearer tok:alice',
        'Content-Type: multipart/form-data; boundary=xx', 'Content-Length: 500000', '', '',
      ].join('\r\n'))
      sock.write('--xx\r\nContent-Disposition: form-data; name="file"; filename="a.ogg"\r\nContent-Type: audio/ogg\r\n\r\nOggS')
    })
  }

  it('cuts off a slow body (408) and frees the room slot', async () => {
    // 판정은 서버 쪽 결과로 한다: 시한에 걸렸다는 알림, 자리 해제, 다음 올리기 성공. 클라이언트가 408 본문을 받았는지는 운에 달려 있다(RST)
    for (const [what, limits, trickle] of [
      ['바이트가 오지 않음', { uploadIdleTimeoutMs: 150, uploadTotalTimeoutMs: 20_000 }, null],
      ['조금씩 계속 보냄', { uploadIdleTimeoutMs: 20_000, uploadTotalTimeoutMs: 300 }, 40],
    ] as const) {
      const outcomes: string[] = []
      const r = await rig({ app: { backingTrackLimits: { ...limits, onUploadOutcome: o => outcomes.push(o) } } })
      await performer(r, 'alice', 1)
      const { text, ms } = await slowUpload(r, trickle)
      assert.ok(await waitFor(() => outcomes.includes('released')), what)
      assert.deepEqual(outcomes, ['timeout', 'released'], `${what}: 서버가 시한으로 끊고 자리를 풀었다`)
      assert.ok(ms < 5000, `${what}: 다른 쪽 시한(20초)을 기다리지 않는다 (${ms} ms)`)
      assert.ok(text === '' || /^HTTP\/1\.1 408 /.test(text), `${what}: 응답을 받았다면 408이다`)
      if (text) assert.match(text, /backing-upload-timeout/)
      assert.equal(r.tracks.objects.size, 0)
      assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201, `${what}: 방의 올리기 자리가 풀려 있다`)
    }
  })

  it('a client that disconnects mid-upload keeps its slots until the server is really done (the cap holds)', async () => {
    const outcomes: string[] = []
    const r = await rig({ maxConcurrentUploads: 1, app: { backingTrackLimits: { onUploadOutcome: o => outcomes.push(o) } } })
    const alice = await performer(r, 'alice', 1)
    await performer(r, 'olga', 2, ROOM2)
    // 저장이 오래 걸리는 저장소: put이 시작되면 알리고, 시험이 풀어 줄 때까지 기다린다
    const realPut = r.tracks.adapter.put
    let putStarted = false
    let finishPut = () => {}
    r.tracks.adapter.put = async (...args) => {
      putStarted = true
      await new Promise<void>(resolve => { finishPut = resolve })
      return realPut(...args)
    }
    // 본문을 다 보낸 뒤(서버가 저장을 시작한 뒤) 응답을 기다리지 않고 끊는다
    const ctl = new AbortController()
    const form = new FormData()
    form.append('title', 't')
    form.append('file', new Blob([new Uint8Array(fixture(OK))]), 'x.ogg')
    const pending = fetch(`${r.http}/api/rooms/${ROOM}/backing-track/upload`, { method: 'POST', headers: bearer('alice'), body: form, signal: ctl.signal })
      .then(() => 'answered', () => 'aborted')
    assert.ok(await waitFor(() => putStarted), '저장이 시작됐다')
    ctl.abort()
    assert.equal(await pending, 'aborted')
    await sleep(150)
    // 끊겼어도 저장이 도는 동안 자리(방·서버 전체)는 그대로다
    assert.deepEqual(outcomes, [], '아직 풀지 않았다')
    const sameRoom = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(sameRoom.status, 409, '같은 방: 아직 올리는 중')
    const otherRoom = await upload(r, 'olga', ROOM2, fixture(OK))
    assert.equal(otherRoom.status, 503, '다른 방: 서버 전체 상한(여기서는 1)이 그대로 지켜진다')
    assert.equal(await code(otherRoom), 'backing-busy')
    // 저장이 끝나면 방에 걸리고(올린 사람은 WS로 안다) 그제야 자리가 풀린다
    finishPut()
    assert.ok(await waitFor(() => outcomes.includes('released')))
    assert.deepEqual(outcomes, ['released'], '한 번만 푼다')
    assert.ok(await waitSeq(alice, 1))
    assert.equal(lastState(alice).by.action, 'load')
    r.tracks.adapter.put = realPut
    assert.equal((await upload(r, 'olga', ROOM2, fixture(OK))).status, 201)
  })

  it('a client that disconnects before the store starts is dropped there (nothing stored, slot freed)', async () => {
    const outcomes: string[] = []
    const r = await rig({ app: { backingTrackLimits: { onUploadOutcome: o => outcomes.push(o) } } })
    await performer(r, 'alice', 1)
    // 본문 일부만 보내고 끊는다
    const { hostname, port, host } = new URL(r.http)
    await new Promise<void>(resolve => {
      const sock = netConnect(Number(port), hostname)
      sock.on('error', () => {})
      sock.on('close', () => resolve())
      sock.write([
        `POST /api/rooms/${ROOM}/backing-track/upload HTTP/1.1`, `Host: ${host}`, 'Authorization: Bearer tok:alice',
        'Content-Type: multipart/form-data; boundary=xx', 'Content-Length: 500000', '', '',
      ].join('\r\n'))
      sock.write('--xx\r\nContent-Disposition: form-data; name="file"; filename="a.ogg"\r\n\r\nOggS', () => setTimeout(() => sock.destroy(), 50))
    })
    assert.ok(await waitFor(() => outcomes.includes('released')))
    assert.deepEqual(outcomes, ['released'])
    assert.ok(!r.tracks.calls.some(c => c.op === 'put'))
    assert.equal(r.gate.current(ROOM), null)
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)
  })

  it('the default supabase driver builds a private room-tracks adapter: uploads are allowed and no public URL exists', async () => {
    // 실제 어댑터 생성 경로(storage/config.ts)를 쓴다 — 네트워크 없이 가짜 Supabase 클라이언트만 넣는다
    const stored = new Map<string, Buffer>()
    const calls: string[] = []
    const fakeSupabase = {
      storage: {
        from: (bucket: string) => ({
          upload: async (key: string, body: Buffer) => { calls.push(`upload ${bucket}/${key}`); stored.set(key, body); return { data: { path: key }, error: null } },
          list: async () => ({ data: [], error: null }),
          remove: async (keys: string[]) => { for (const k of keys) stored.delete(k); return { data: [], error: null } },
          createSignedUrl: async (key: string, ttl: number) => ({ data: { signedUrl: `https://proj.supabase.co/storage/v1/object/sign/${bucket}/${key}?token=t&ttl=${ttl}` }, error: null }),
          getPublicUrl: (key: string) => { calls.push(`getPublicUrl ${key}`); return { data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${key}` } } },
        }),
      },
    }
    const adapter = createStorageAdapter({ driver: 'supabase' }, 'room-tracks', fakeSupabase as never)!
    assert.equal(adapter.driver, 'supabase')
    assert.equal(adapter.publicUrl('prod/boot/room/track/mix.ogg'), null, 'room-tracks에는 공개 URL이 없다')
    // 다른 버킷은 기존대로 공개 버킷이다(이 변경이 건드리지 않는다)
    assert.match(createStorageAdapter({ driver: 'supabase' }, 'audio-stems', fakeSupabase as never)!.publicUrl('u/s/vocals.ogg')!, /\/object\/public\/audio-stems\//)

    const r = await rig({ tracksAdapter: adapter })
    await performer(r, 'alice', 1)
    assert.equal(r.service.uploadsOff, null, '기본 드라이버에서 올리기가 꺼지지 않는다')
    assert.equal(r.service.hasStorage, true)
    assert.equal(await r.service.sweepStartup(), 0)
    const trackId = await load(r, 'alice')
    assert.deepEqual([...stored.keys()], [`${ENV}/${r.service.bootId}/${ROOM}/${trackId}/mix.ogg`])
    const body = (await (await urls(r, 'alice', ROOM, trackId)).json()) as { stems: { url: string }[] }
    assert.match(body.stems[0].url, /\/object\/sign\/room-tracks\/.*ttl=600/, '서명 URL만 내준다')
    assert.ok(!body.stems[0].url.includes('/object/public/'))
    assert.ok(!calls.some(c => c.startsWith('getPublicUrl') && c.includes(trackId)), '올린 곡의 공개 URL을 만든 적이 없다')
  })

  it('without the room-tracks storage: upload is 503 but history tracks still work', async () => {
    const r = await rig({ storage: null })
    const alice = await performer(r, 'alice', 1)
    const res = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(res.status, 503)
    assert.equal(await code(res), 'backing-storage-unavailable')
    const ok = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })
    assert.equal(ok.status, 201)
    assert.ok(await waitSeq(alice, 1))
  })

  it('without an environment prefix (production with no ROOM_TRACKS_ENV): only uploads are off', async () => {
    const r = await rig({ env: null })
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    assert.equal(r.service.uploadsOff, 'no-env')
    const res = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(res.status, 503)
    assert.equal(await code(res), 'backing-storage-unavailable')
    // 기록 곡과 시그널링은 그대로 된다
    const ok = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })
    assert.equal(ok.status, 201)
    const { trackId } = (await ok.json()) as { trackId: string }
    bob.send({ type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: 0, startUs: 1 })
    assert.ok(await waitSeq(alice, 2))
    assert.equal((await urls(r, 'bob', ROOM, trackId)).status, 200)
    // 접두사가 없으면 아무것도 쓰지도 지우지도 훑지도 않는다
    r.tracks.objects.set('prod/boot/x/y/mix.ogg', { body: Buffer.from('x') })
    assert.equal(await r.service.sweepStartup(), 0)
    assert.equal(await r.service.sweepOrphans(), 0)
    await r.service.deleteObject('prod/boot/x/y/mix.ogg')
    assert.equal(r.tracks.objects.size, 1)
    assert.equal(r.tracks.calls.length, 0, '저장소를 한 번도 부르지 않는다')
  })

  it('a storage that would expose room-tracks under a public URL is never used', async () => {
    // s3 드라이버 + 버킷 루트를 가리키는 S3_PUBLIC_BASE_URL: room-tracks/ 도 서명 없이 읽힌다 → 올리기를 끈다
    const r = await rig({ publicBase: 'https://files.example' })
    await performer(r, 'alice', 1)
    assert.equal(r.service.uploadsOff, 'public-storage')
    const res = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(res.status, 503)
    assert.equal(await code(res), 'backing-storage-unavailable')
    assert.equal(r.tracks.objects.size, 0)
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 201)
    // 정상 설정에서 내주는 URL은 늘 서명 URL이다(publicUrl을 URL로 쓰는 코드가 없다)
    const ok = await rig()
    await performer(ok, 'alice', 1)
    assert.equal(ok.service.uploadsOff, null)
    const trackId = await load(ok, 'alice')
    const body = (await (await urls(ok, 'alice', ROOM, trackId)).json()) as { stems: { url: string }[] }
    assert.match(body.stems[0].url, /^https:\/\/signed\.test\/room-tracks\/.*\?ttl=600$/)
  })

  it('a bucket that rejects writes gives 503 and leaves the room without a track', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    r.tracks.adapter.put = async () => { throw new Error('Bucket not found') }
    const res = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(res.status, 503)
    assert.equal(await code(res), 'backing-storage-unavailable')
    assert.equal(r.gate.current(ROOM), null)
  })

  it('an app without the service answers 503 on all three routes', async () => {
    const app = createApp({ supabase: null, verifyToken: testVerifier, rateLimits: false, imageStorage: null, legacyImageStorage: null, postRepository: null })
    const base = `${await harness.listenHttp(app)}/api/rooms/${ROOM}/backing-track`
    const h = bearer('alice')
    assert.equal((await fetch(`${base}/upload`, { method: 'POST', headers: h })).status, 503)
    assert.equal((await fetch(`${base}/from-stems`, { method: 'POST', headers: h })).status, 503)
    assert.equal((await fetch(`${base}/${ROOM2}/urls`, { headers: h })).status, 503)
  })

  it('cleans titles', () => {
    assert.equal(backingTitle('  a\tb\n '), 'a b')
    assert.equal(backingTitle(''), '제목 없음')
    assert.equal(backingTitle(undefined), '제목 없음')
    assert.equal(backingTitle(['x']), '제목 없음')
    assert.equal(backingTitle('가'.repeat(150)).length, 100)
    assert.equal(backingTitle('a'.repeat(99) + '🎸'), 'a'.repeat(99), '짝 잃은 서로게이트를 남기지 않는다')
  })
})

describe('backing track — from my stem-separation history (POST …/from-stems)', () => {
  it('points at the caller’s own completed record without copying anything', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const res = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN, userId: 'mallory', isHost: true })
    assert.equal(res.status, 201)
    const { trackId } = (await res.json()) as { trackId: string }
    assert.ok(await waitSeq(bob, 1))
    const s = lastState(bob)
    assert.deepEqual(s.track, { trackId, title: 'song-aaaa.mp3', source: 'stems', stems: ['vocals', 'drums'], durationFrames: framesOf(OK) })
    assert.deepEqual(s.stemsOn, { vocals: true, drums: true })
    assert.equal(s.by.clientId, alice.id)
    assert.equal(r.tracks.objects.size, 0, '복사하지 않는다')
    assert.ok(!r.stems.calls.some(c => c.op === 'get'), '스템 전체를 받지 않는다(머리·꼬리만)')
    const ranges = r.stems.calls.filter(c => c.op === 'getRange')
    assert.equal(ranges.length, 2, '스템 하나의 머리와 꼬리')
  })

  it('rejects other people’s, expired, unfinished, WAV, too long and missing records', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const cases: [string, string, number, string][] = [
      ['남의 기록', SEP_OTHER, 404, 'backing-source-not-found'],
      ['없는 기록', NO_ROOM, 404, 'backing-source-not-found'],
      ['만료', SEP_EXPIRED, 404, 'backing-source-not-found'],
      ['미완료', SEP_PENDING, 404, 'backing-source-not-found'],
      ['옛 WAV 스템', SEP_WAV, 415, 'backing-unsupported-format'],
      ['10분 초과', SEP_LONG, 413, 'backing-too-long'],
      ['객체 없음', SEP_MISSING, 415, 'backing-unsupported-format'],
    ]
    for (const [what, separationId, status, want] of cases) {
      const res = await fromStems(r, 'alice', ROOM, { separationId })
      assert.equal(res.status, status, what)
      assert.equal(await code(res), want, what)
    }
    assert.equal((await fromStems(r, 'alice', ROOM, {})).status, 400)
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: 'x' })).status, 400)
    assert.equal((await fromStems(r, null, ROOM, { separationId: SEP_OWN })).status, 401)
    // mallory의 기록을 mallory가 고르는 것은 방 밖이라 403 — 본문으로 alice인 척해도 같다
    const outsider = await fromStems(r, 'mallory', ROOM, { separationId: SEP_OTHER, userId: 'alice' })
    assert.equal(outsider.status, 403)
    await member(r, 'vera')
    assert.equal((await fromStems(r, 'vera', ROOM, { separationId: SEP_OWN })).status, 403, '관람자')
    await sleep(40)
    assert.equal(states(alice).length, 0)
  })

  it('a stem without a CRC-valid last page is rejected after one wider read (70 KB, then 256 KB)', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    const folder = r.rows.get(SEP_OWN)!.storage_folder
    const sizes = () => r.stems.calls.filter(c => c.op === 'getRange').map(c => (c.arg as [string, number, number])).map(a => a[2] - a[1] + 1)
    // 끝이 잘린 작은 파일: 첫 읽기가 이미 파일 전체라 넓혀 읽지 않는다
    const whole = fixture('ok/limit-600_5s.ogg')
    r.stems.objects.set(`${folder}/vocals.ogg`, { body: whole.subarray(0, whole.length - 7) })
    r.stems.calls.length = 0
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 415)
    assert.deepEqual(sizes(), [512, whole.length - 7])
    // 머리는 멀쩡한데 뒤 300 KB가 쓰레기인 큰 파일: 70 KB → 256 KB → 거부
    r.stems.objects.set(`${folder}/vocals.ogg`, { body: Buffer.concat([whole, Buffer.alloc(300 * 1024, 0x4f)]) })
    r.stems.calls.length = 0
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 415)
    assert.deepEqual(sizes(), [512, 70 * 1024, 256 * 1024])
    // 마지막 페이지 앞에 쓰레기가 얼마든 있어도 꼬리만 읽어 길이를 안다
    r.stems.objects.set(`${folder}/vocals.ogg`, { body: whole })
    r.stems.calls.length = 0
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 201)
    assert.equal(r.gate.current(ROOM)!.track.durationFrames, framesOf('ok/limit-600_5s.ogg'))
  })
})

describe('backing track — signed URLs (GET …/:trackId/urls)', () => {
  it('gives the room’s performers 10-minute URLs for the current track only', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    await performer(r, 'bob', 2)
    await member(r, 'vera')
    await performer(r, 'olga', 3, ROOM2)
    const trackId = await load(r, 'alice')

    const res = await urls(r, 'bob', ROOM, trackId)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const body = (await res.json()) as { stems: { name: string; url: string; bytes: number }[]; expiresAt: string }
    const key = `${ENV}/${r.service.bootId}/${ROOM}/${trackId}/mix.ogg`
    assert.deepEqual(body.stems, [{ name: 'mix', url: `https://signed.test/room-tracks/${key}?ttl=600`, bytes: fixture(OK).length }])
    assert.equal(Date.parse(body.expiresAt), r.clock.now + 600_000)

    for (const [who, user, room] of [['관람자', 'vera', ROOM], ['방 밖', 'nobody', ROOM], ['다른 방의 연주자', 'olga', ROOM]]) {
      const denied = await urls(r, user, room, trackId)
      assert.equal(denied.status, 403, who)
      assert.equal(denied.headers.get('cache-control'), 'no-store')
    }
    assert.equal((await urls(r, null, ROOM, trackId)).status, 401)
    assert.equal((await urls(r, 'olga', ROOM2, trackId)).status, 404, '다른 방의 곡 id')
    const stale = await urls(r, 'bob', ROOM, NO_ROOM)
    assert.equal(stale.status, 404)
    assert.equal(await code(stale), 'backing-stale-track')

    // 교체된 곡의 URL은 더 내주지 않는다
    const next = await load(r, 'bob', OK2)
    assert.equal((await urls(r, 'alice', ROOM, trackId)).status, 404)
    assert.equal((await urls(r, 'alice', ROOM, next)).status, 200)
  })

  it('an engine-off performer can still fetch (only loading needs the engine)', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    const ned = await member(r, 'ned')
    ned.send({ type: 'start-performing', instrument: 'bass' })
    assert.ok(await waitFor(() => r.gate.isRoomPerformer(ROOM, 'ned')))
    const trackId = await load(r, 'alice')
    assert.equal((await urls(r, 'ned', ROOM, trackId)).status, 200)
  })

  it('history tracks: signs storage:// refs, passes public URLs through, unloads when the record is gone', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    let res = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })
    let trackId = ((await res.json()) as { trackId: string }).trackId
    const folder = r.rows.get(SEP_OWN)!.storage_folder
    const bytes = fixture(OK).length
    // bob은 기록의 주인이 아니어도 그 방의 연주자라 받는다
    let body = (await (await urls(r, 'bob', ROOM, trackId)).json()) as { stems: unknown[] }
    assert.deepEqual(body.stems, [
      { name: 'vocals', url: `https://signed.test/audio-stems/${folder}/vocals.ogg?ttl=600`, bytes },
      { name: 'drums', url: `https://signed.test/audio-stems/${folder}/drums.ogg?ttl=600`, bytes },
    ])

    res = await fromStems(r, 'alice', ROOM, { separationId: SEP_LEGACY })
    assert.equal(res.status, 201)
    trackId = ((await res.json()) as { trackId: string }).trackId
    const legacyFolder = r.rows.get(SEP_LEGACY)!.storage_folder
    body = (await (await urls(r, 'bob', ROOM, trackId)).json()) as { stems: unknown[] }
    assert.deepEqual(body.stems, [
      { name: 'vocals', url: LEGACY_URL(legacyFolder, 'vocals'), bytes: fixture(OK2).length },
      { name: 'drums', url: LEGACY_URL(legacyFolder, 'drums'), bytes: fixture(OK2).length },
    ])

    // 기록이 삭제됨 → 다음 URL 요청에서 곡을 내린다
    r.rows.delete(SEP_LEGACY)
    const gone = await urls(r, 'bob', ROOM, trackId)
    assert.equal(gone.status, 404)
    assert.equal(await code(gone), 'backing-source-gone')
    for (const c of [alice, bob]) {
      assert.ok(await c.waitFor(m => m.type === 'backing-state' && m.track === null))
      const s = lastState(c)
      assert.equal(s.by.action, 'unload')
      assert.equal(s.by.reason, 'source-gone')
      assert.equal(s.by.clientId, bob.id)
    }
    assert.ok(r.stems.objects.size > 0 && r.legacy.objects.size > 0, '기록 곡의 원본은 지우지 않는다')
    assert.ok(!r.stems.calls.some(c => c.op === 'delete') && !r.legacy.calls.some(c => c.op === 'delete'))
  })
  it('a DB error looking up the record is not "gone": 503 retryable, the room keeps its track (PR #357 M1)', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const res = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })
    const trackId = ((await res.json()) as { trackId: string }).trackId
    assert.ok(await bob.waitFor(m => m.type === 'backing-state' && (m.track as { trackId?: string } | null)?.trackId === trackId))
    const before = states(bob).length

    r.db.down = true
    const down = await urls(r, 'bob', ROOM, trackId)
    assert.equal(down.status, 503)
    assert.equal(await code(down), 'backing-unavailable')
    // 고르기도 "기록 없음"(404)이 아니라 503
    const pick = await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })
    assert.equal(pick.status, 503)
    assert.equal(r.gate.current(ROOM)?.track.trackId, trackId, 'the room keeps its track')

    r.db.down = false
    assert.equal((await urls(r, 'bob', ROOM, trackId)).status, 200, 'retry works once the DB is back')
    await sleep(50)
    for (const c of [alice, bob]) assert.ok(!states(c).some(s => s.track === null), 'nobody saw an unload')
    assert.equal(states(bob).length, before, 'no backing-state change was broadcast')
  })
})

describe('backing-control — who may operate and in what order', () => {
  it('applies operations in arrival order, bumps seq, and stamps identity itself', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const viewer = await member(r, 'vera')
    const trackId = await load(r, 'alice')
    const dur = framesOf(OK)

    bob.send({ type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: 480, startUs: 5_000_000,
      from: alice.id, refPeerId: alice.id, by: { clientId: alice.id, nickname: 'spoof' }, userId: 'alice', seq: 99 })
    for (const c of [alice, bob]) {
      assert.ok(await waitSeq(c, 2))
      const s = lastState(c)
      assert.deepEqual(s.transport, { playing: true, posFrames: 480, startUs: 5_000_000, refPeerId: bob.id }, 'refPeerId = 누른 연결')
      assert.equal(s.by.clientId, bob.id)
      assert.equal(s.by.action, 'play')
      assert.notEqual(s.by.nickname, 'spoof')
    }

    alice.send({ type: 'backing-control', trackId, op: 'transport', action: 'seek', playing: true, posFrames: dur, startUs: 6_000_000 })
    assert.ok(await waitSeq(bob, 3))
    assert.deepEqual(lastState(bob).transport, { playing: true, posFrames: dur, startUs: 6_000_000, refPeerId: alice.id })

    alice.send({ type: 'backing-control', trackId, op: 'transport', action: 'pause', playing: false, posFrames: 960, startUs: 1 })
    assert.ok(await waitSeq(bob, 4))
    assert.deepEqual(lastState(bob).transport, { playing: false, posFrames: 960, startUs: null, refPeerId: null }, '정지면 startUs·refPeerId 없음')

    bob.send({ type: 'backing-control', trackId, op: 'transport', action: 'seek', playing: false, posFrames: 0 })
    assert.ok(await waitSeq(alice, 5))
    assert.equal(lastState(alice).by.action, 'seek')

    bob.send({ type: 'backing-control', trackId, op: 'stem', stem: 'mix', on: false })
    assert.ok(await waitSeq(alice, 6))
    assert.deepEqual(lastState(alice).stemsOn, { mix: false })
    assert.equal(lastState(alice).by.action, 'stem')

    await sleep(50)
    assert.equal(states(viewer).length, 0, '관람자에게는 보내지 않는다')
    assert.deepEqual(states(alice).map(s => s.seq), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(states(bob).map(s => s.seq), [1, 2, 3, 4, 5, 6])
  })

  it('rejects invalid operations with backing-invalid and resends the current state', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    const dur = framesOf(OK)
    const t = { type: 'backing-control', trackId, op: 'transport' }
    const bad: Record<string, unknown>[] = [
      { ...t, action: 'play', playing: true, posFrames: 0 }, // 재생인데 startUs 없음
      { ...t, action: 'play', playing: false, posFrames: 0 },
      { ...t, action: 'pause', playing: true, posFrames: 0, startUs: 1 },
      { ...t, action: 'stop', playing: false, posFrames: 0 },
      { ...t, action: 'seek', posFrames: 0 },
      { ...t, action: 'seek', playing: false, posFrames: -1 },
      { ...t, action: 'seek', playing: false, posFrames: dur + 1 },
      { ...t, action: 'seek', playing: false, posFrames: 1.5 },
      { ...t, action: 'seek', playing: false, posFrames: '0' },
      { ...t, action: 'play', playing: true, posFrames: 0, startUs: -1 },
      { ...t, action: 'play', playing: true, posFrames: 0, startUs: 2 ** 53 },
      { ...t, action: 'play', playing: true, posFrames: 0, startUs: '5' },
      { ...t, action: 'play', playing: true, posFrames: 0, startUs: 1.5 }, // 정수 µs만
      { ...t, action: 'seek', playing: true, posFrames: 0, startUs: Number.MAX_SAFE_INTEGER + 2 },
      { type: 'backing-control', trackId, op: 'stem', stem: 'vocals', on: true }, // 그 곡에 없는 스템
      { type: 'backing-control', trackId, op: 'stem', stem: 'mix', on: 'yes' },
      { type: 'backing-control', trackId, op: 'stem', stem: '__proto__', on: true },
      { type: 'backing-control', trackId, op: 'ended' }, // seq 없음
      { type: 'backing-control', trackId, op: 'load' },
      { type: 'backing-control', trackId },
      { type: 'backing-control', op: 'unload' },
    ]
    for (const [i, m] of bad.entries()) {
      alice.inbox.length = 0
      alice.send(m)
      assert.ok(await alice.waitFor(x => x.type === 'error'), `case ${i}`)
      assert.deepEqual(errors(alice), ['backing-invalid'], `case ${i}`)
      assert.ok(await alice.waitFor(x => x.type === 'backing-state'), `case ${i}: 현재 상태를 다시 보낸다`)
      assert.equal(lastState(alice).seq, 1, `case ${i}: 반영되지 않는다`)
      await sleep(210) // 조작 버킷(초당 5회)을 넘지 않게
    }
    assert.equal(states(bob).length, 1, '거부는 다른 사람에게 보내지 않는다')
  })

  it('rejects spectators, anonymous members and engine-off performers; outsiders are ignored', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const viewer = await member(r, 'vera')
    const anon = await member(r, null)
    const ned = await member(r, 'ned')
    ned.send({ type: 'start-performing', instrument: 'bass' })
    const olga = await performer(r, 'olga', 3, ROOM2)
    const lobby = await harness.client(r.ws)
    const trackId = await load(r, 'alice')
    const play = { type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: 0, startUs: 1, isHost: true, userId: 'alice' }

    for (const c of [viewer, anon, ned, olga]) c.send(play)
    for (const c of [viewer, anon]) {
      assert.ok(await c.waitFor(m => m.type === 'error' && m.code === 'backing-not-performer'))
      c.send({ type: 'backing-ready', trackId, status: 'ready' })
    }
    assert.ok(await ned.waitFor(m => m.type === 'error' && m.code === 'backing-not-performer'))
    assert.ok(await ned.waitFor(m => m.type === 'backing-state' && m.seq === 1), '연주자에게는 현재 상태를 같이 보낸다')
    // 다른 방의 연주자: 자기 방에는 곡이 없다
    assert.ok(await olga.waitFor(m => m.type === 'error' && m.code === 'backing-stale-track'))
    lobby.send({ type: 'auth', accessToken: 'tok:alice' }) // 로그인했지만 방에 없는 연결(alice의 다른 기기)
    assert.ok(await lobby.waitFor(m => m.type === 'auth-result'))
    lobby.send(play)
    lobby.send({ type: 'backing-ready', trackId, status: 'ready' })
    await sleep(80)
    assert.equal(lobby.inbox.filter(m => String(m.type).startsWith('backing') || m.type === 'error').length, 0, '방 밖의 연결은 무시')
    assert.deepEqual([states(viewer).length, states(anon).length, states(olga).length], [0, 0, 0], '관람자·익명·다른 방에는 상태가 가지 않는다')
    assert.equal(viewer.inbox.filter(m => m.type === 'backing-ready-state').length, 0)
    assert.equal(lastState(alice).seq, 1)
    assert.equal(lastState(alice).transport.playing, false)
  })

  it('refuses operations aimed at a replaced or unloaded track (backing-stale-track)', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const first = await load(r, 'alice')
    const second = await load(r, 'bob', OK2)
    assert.ok(await waitSeq(alice, 2))
    assert.equal(lastState(alice).track.trackId, second)
    assert.deepEqual(lastState(alice).ready, {})

    alice.send({ type: 'backing-control', trackId: first, op: 'transport', action: 'play', playing: true, posFrames: 0, startUs: 1 })
    assert.ok(await alice.waitFor(m => m.type === 'error' && m.code === 'backing-stale-track'))
    assert.ok(await alice.waitFor(m => m.type === 'backing-state' && m.seq === 2 && states(alice).length === 3))
    assert.equal(lastState(bob).transport.playing, false, '새 곡에 닿지 않는다')

    bob.send({ type: 'backing-control', trackId: second, op: 'unload' })
    assert.ok(await waitSeq(alice, 3))
    const s = lastState(alice)
    assert.deepEqual([s.track, s.stemsOn, s.ready, s.by.action], [null, {}, {}, 'unload'])
    assert.deepEqual(s.transport, { playing: false, posFrames: 0, startUs: null, refPeerId: null })
    alice.send({ type: 'backing-control', trackId: second, op: 'unload' })
    assert.ok(await alice.waitFor(m => m.type === 'error' && m.code === 'backing-stale-track' && states(alice).length >= 4))
    assert.equal(lastState(alice).seq, 3)
  })

  it('applies the first `ended` for the current seq only', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    alice.send({ type: 'backing-control', trackId, op: 'ended', seq: 1 }) // 재생 중이 아님 → 버림
    alice.send({ type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: 0, startUs: 10 })
    assert.ok(await waitSeq(bob, 2))
    bob.send({ type: 'backing-control', trackId, op: 'ended', seq: 1 }) // 옛 seq → 버림
    alice.send({ type: 'backing-control', trackId, op: 'ended', seq: 2 })
    bob.send({ type: 'backing-control', trackId, op: 'ended', seq: 2 })
    assert.ok(await waitSeq(alice, 3))
    await sleep(80)
    for (const c of [alice, bob]) {
      assert.deepEqual(states(c).map(s => s.seq), [1, 2, 3], '두 엔진이 같이 끝을 알려도 한 번만 반영')
      assert.deepEqual(lastState(c).transport, { playing: false, posFrames: 0, startUs: null, refPeerId: null })
      assert.equal(lastState(c).by.action, 'ended')
      assert.deepEqual(errors(c), [])
    }
  })

  it('limits operations to 5 per second per connection (backing-rate-limited)', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    for (let i = 0; i < 8; i++) alice.send({ type: 'backing-control', trackId, op: 'stem', stem: 'mix', on: i % 2 === 0 })
    assert.ok(await alice.waitFor(m => m.type === 'error' && m.code === 'backing-rate-limited'))
    await sleep(80)
    const applied = lastState(bob).seq - 1
    assert.ok(applied >= 5 && applied <= 6, `한 번에 5개(+그사이 충전분)만 반영: ${applied}`)
    assert.equal(errors(alice).filter(c => c === 'backing-rate-limited').length, 8 - applied)
    // 다른 연결의 버킷은 따로다
    bob.send({ type: 'backing-control', trackId, op: 'stem', stem: 'mix', on: true })
    assert.ok(await waitSeq(alice, applied + 2))
  })

  it('concurrent operations from several performers reach everyone in one order', async () => {
    const r = await rig()
    const players = [await performer(r, 'alice', 1), await performer(r, 'bob', 2), await performer(r, 'carol', 3)]
    const trackId = await load(r, 'alice')
    for (const p of players) assert.ok(await waitSeq(p, 1))
    // 세 사람이 동시에 4개씩: 재생·이동·정지·스템이 섞인다
    for (let i = 0; i < 4; i++) {
      players.forEach((p, k) => {
        const pos = (k + 1) * 1000 + i
        p.send(i % 2 === 0
          ? { type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: pos, startUs: pos }
          : { type: 'backing-control', trackId, op: 'transport', action: 'pause', playing: false, posFrames: pos })
      })
    }
    for (const p of players) assert.ok(await waitSeq(p, 13))
    await sleep(60)
    const seen = players.map(p => states(p).map(s => JSON.stringify([s.seq, s.transport, s.by.clientId, s.by.action])))
    assert.deepEqual(seen[0].length, 13)
    assert.deepEqual(seen[1], seen[0], '모두 같은 순서로 같은 상태를 본다')
    assert.deepEqual(seen[2], seen[0])
    assert.deepEqual(states(players[0]).map(s => s.seq), Array.from({ length: 13 }, (_, i) => i + 1), 'seq는 빠짐없이 1씩 오른다')
    // 한 연결이 보낸 순서는 지켜진다(연결별 순차 처리)
    for (const [k, p] of players.entries()) {
      const mine = states(players[0]).filter(s => s.by.clientId === p.id && s.by.action !== 'load').map(s => s.transport.posFrames)
      assert.deepEqual(mine, [0, 1, 2, 3].map(i => (k + 1) * 1000 + i))
    }
    // 마지막 조작이 이긴다: 마지막 상태가 모두 같다
    assert.deepEqual(lastState(players[1]), lastState(players[0]))
  })
})

describe('backing-ready — per-performer load status', () => {
  it('relays ready states without bumping seq and clears them with the track', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const viewer = await member(r, 'vera')
    const trackId = await load(r, 'alice')
    const ready = (c: TestClient) => c.inbox.filter(m => m.type === 'backing-ready-state').at(-1)

    bob.send({ type: 'backing-ready', trackId, status: 'loading', from: alice.id })
    assert.ok(await alice.waitFor(m => m.type === 'backing-ready-state'))
    assert.deepEqual(ready(alice), { type: 'backing-ready-state', trackId, ready: { [bob.id]: 'loading' } })
    bob.send({ type: 'backing-ready', trackId, status: 'ready' })
    alice.send({ type: 'backing-ready', trackId, status: 'error', code: 'decode failed\n<b>' })
    assert.ok(await bob.waitFor(m => m.type === 'backing-ready-state' && m.ready[alice.id] === 'error'))
    assert.deepEqual(ready(bob).ready, { [bob.id]: 'ready', [alice.id]: 'error' })
    assert.ok(!JSON.stringify(ready(bob)).includes('decode'), '오류 코드는 중계하지 않는다')

    // 같은 값을 다시 보내면 알리지 않는다
    const before = bob.inbox.length
    bob.send({ type: 'backing-ready', trackId, status: 'ready' })
    // 옛 곡·틀린 값
    bob.send({ type: 'backing-ready', trackId: NO_ROOM, status: 'ready' }) // 조용히 버림
    bob.send({ type: 'backing-ready', trackId, status: 'done' })
    assert.ok(await bob.waitFor(m => m.type === 'error' && m.code === 'backing-invalid'))
    assert.equal(bob.inbox.slice(before).filter(m => m.type === 'backing-ready-state').length, 0)
    assert.equal(lastState(bob).seq, 1, 'seq를 올리지 않는다')

    // 다음 조작의 상태에 준비 표시가 실린다
    alice.send({ type: 'backing-control', trackId, op: 'stem', stem: 'mix', on: false })
    assert.ok(await waitSeq(bob, 2))
    assert.deepEqual(lastState(bob).ready, { [bob.id]: 'ready', [alice.id]: 'error' })

    // 곡이 바뀌면 빈다
    await load(r, 'alice', OK2)
    assert.ok(await waitSeq(bob, 3))
    assert.deepEqual(lastState(bob).ready, {})
    await sleep(40)
    assert.equal(viewer.inbox.filter(m => String(m.type).startsWith('backing')).length, 0)
  })

  it('drops a performer’s entry when they leave or stop performing', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const carol = await performer(r, 'carol', 3)
    const trackId = await load(r, 'alice')
    for (const c of [alice, bob, carol]) c.send({ type: 'backing-ready', trackId, status: 'ready' })
    assert.ok(await alice.waitFor(m => m.type === 'backing-ready-state' && Object.keys(m.ready).length === 3))

    const latest = () => alice.inbox.filter(m => m.type === 'backing-ready-state').at(-1).ready
    assert.ok(await waitFor(() => Object.keys(latest()).length === 3))
    bob.send({ type: 'stop-performing' })
    assert.ok(await waitFor(() => !(bob.id in latest())))
    assert.deepEqual(Object.keys(latest()).sort(), [alice.id, carol.id].sort())
    carol.send({ type: 'leave' })
    assert.ok(await waitFor(() => !(carol.id in latest())))
    assert.deepEqual(latest(), { [alice.id]: 'ready' })
    assert.equal(lastState(alice).seq, 1, '기준이 아닌 사람이 나가면 seq는 그대로')
  })
})

describe('backing track — late join and reference-peer loss', () => {
  const play = (trackId: string, posFrames = 4800, startUs = 9_000_000_000_000) =>
    ({ type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames, startUs })

  it('replays the current state to a performer whose engine comes up later', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const trackId = await load(r, 'alice')
    alice.send(play(trackId))
    assert.ok(await waitSeq(alice, 2))

    const late = await member(r, 'lena')
    late.send({ type: 'start-performing', instrument: 'keys' })
    await sleep(60)
    assert.equal(states(late).length, 0, '엔진을 켜기 전에는 보내지 않는다')
    late.send({ type: 'native-descriptor', descriptor: desc(7) })
    assert.ok(await waitSeq(late, 2))
    assert.deepEqual(lastState(late), lastState(alice))
    assert.equal(states(alice).length, 2, '다른 사람에게 다시 보내지 않는다')

    // 같은 엔진의 재알림(WS 재개·회신, ssrc 같음)은 다시 보내 주기만 한다
    alice.send({ type: 'native-descriptor', descriptor: desc(1) })
    assert.ok(await alice.waitFor(() => states(alice).length === 3))
    assert.equal(lastState(alice).seq, 2)
    assert.equal(lastState(alice).transport.playing, true)

    // 곡을 내린 뒤 들어온 엔진도 "곡 없음"을 받는다(seq가 이어진다)
    alice.send({ type: 'backing-control', trackId, op: 'unload' })
    assert.ok(await waitSeq(late, 3))
    const later = await performer(r, 'mona', 8)
    assert.ok(await waitSeq(later, 3))
    assert.equal(lastState(later).track, null)
  })

  it('pauses when the reference performer leaves, without trusting the client’s startUs', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    bob.send(play(trackId)) // startUs가 터무니없이 커도
    assert.ok(await waitSeq(alice, 2))
    const nickname = lastState(alice).by.nickname
    bob.send({ type: 'leave' })
    assert.ok(await waitSeq(alice, 3))
    const s = lastState(alice)
    assert.deepEqual(s.transport, { playing: false, posFrames: 4800, startUs: null, refPeerId: null }, '시작 여유(1초) 안이라 위치 그대로')
    assert.deepEqual([s.by.clientId, s.by.nickname, s.by.action, s.by.reason], [bob.id, nickname, 'ref-lost', 'left'])
    assert.ok(!states(bob).some(x => x.seq === 3), '나간 사람에게는 보내지 않는다')
  })

  it('a non-reference performer leaving changes nothing', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    alice.send(play(trackId))
    assert.ok(await waitSeq(bob, 2))
    bob.send({ type: 'native-leave' })
    bob.send({ type: 'leave' })
    await sleep(100)
    assert.equal(lastState(alice).seq, 2)
    assert.equal(lastState(alice).transport.playing, true)
  })

  it('pauses on native-leave, stop-performing and demotion of the reference performer', async () => {
    for (const how of ['native-leave', 'stop-performing', 'demote'] as const) {
      const r = await rig()
      const host = await performer(r, 'host', 1)
      const bob = await performer(r, 'bob', 2)
      const trackId = await load(r, 'host')
      bob.send({ type: 'backing-ready', trackId, status: 'ready' })
      bob.send(play(trackId, 100))
      assert.ok(await waitSeq(host, 2), how)
      if (how === 'demote') host.send({ type: 'demote-performer', targetId: bob.id })
      else bob.send({ type: how })
      assert.ok(await waitSeq(host, 3), how)
      const s = lastState(host)
      assert.deepEqual(s.transport, { playing: false, posFrames: 100, startUs: null, refPeerId: null }, how)
      assert.deepEqual([s.by.clientId, s.by.action, s.by.reason], [bob.id, 'ref-lost', 'left'], how)
      // 엔진만 내린 연주자는 준비 표시가 남고(음원 저장소는 엔진 재시작 뒤에도 남는다), 연주를 멈춘 사람은 빠진다
      assert.deepEqual(s.ready, how === 'native-leave' ? { [bob.id]: 'ready' } : {}, how)
      if (how === 'native-leave') assert.ok(await waitSeq(bob, 3), '아직 연주자라 받는다')
    }
  })

  it('pauses when the reference engine restarts with a new ssrc (engine-restart), and tells the restarted client too', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    bob.send(play(trackId, 2400))
    assert.ok(await waitSeq(alice, 2))
    bob.send({ type: 'native-descriptor', descriptor: desc(22) }) // native-leave 없이 새 엔진
    for (const c of [alice, bob]) {
      assert.ok(await waitSeq(c, 3))
      const s = lastState(c)
      assert.deepEqual(s.transport, { playing: false, posFrames: 2400, startUs: null, refPeerId: null })
      assert.deepEqual([s.by.clientId, s.by.action, s.by.reason], [bob.id, 'ref-lost', 'engine-restart'])
    }
    assert.equal(states(bob).filter(s => s.seq === 3).length, 1, '한 번만 받는다')
    // 기준이 아닌 엔진의 재시작은 그 연결에 다시 보내 주기만 한다
    alice.send(play(trackId, 0))
    assert.ok(await waitSeq(bob, 4))
    bob.send({ type: 'native-descriptor', descriptor: desc(23) })
    assert.ok(await bob.waitFor(() => states(bob).filter(s => s.seq === 4).length === 2))
    assert.equal(lastState(alice).seq, 4)
  })

  it('keeps the state while the reference connection is only dropped (resume grace)', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const trackId = await load(r, 'alice')
    bob.send(play(trackId))
    assert.ok(await waitSeq(alice, 2))
    bob.ws.terminate() // WS만 끊김: 엔진은 살아 있고 재개 유예 중이다
    await sleep(150)
    assert.equal(lastState(alice).seq, 2)
    assert.equal(lastState(alice).transport.refPeerId, bob.id)
  })
})

describe('backing track — one user, a second connection', () => {
  it('a new connection of the same user replaces the old one in the room; the reference is lost with it', async () => {
    const r = await rig()
    const bob = await performer(r, 'bob', 2)
    const first = await performer(r, 'alice', 1)
    const trackId = await load(r, 'alice')
    first.send({ type: 'backing-control', trackId, op: 'transport', action: 'play', playing: true, posFrames: 10, startUs: 1 })
    assert.ok(await waitSeq(bob, 2))
    assert.equal(lastState(bob).transport.refPeerId, first.id)

    // 같은 사용자가 다른 기기·탭으로 다시 들어온다: 옛 연결은 방에서 빠진다(membership 5단계) → 기준 이탈
    const second = await member(r, 'alice')
    assert.ok(await waitSeq(bob, 3))
    assert.deepEqual([lastState(bob).by.clientId, lastState(bob).by.action, lastState(bob).by.reason], [first.id, 'ref-lost', 'left'])
    assert.equal(r.gate.canLoad(ROOM, 'alice'), false, '새 연결은 아직 엔진을 켜지 않았다')
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 403)
    assert.equal((await urls(r, 'alice', ROOM, trackId)).status, 403, '연주를 시작하기 전에는 관람자다')

    second.send({ type: 'start-performing', instrument: 'guitar' })
    second.send({ type: 'native-descriptor', descriptor: desc(9) })
    assert.ok(await waitSeq(second, 3), '엔진을 켜면 현재 상태를 받는다')
    const next = await load(r, 'alice', OK2)
    assert.ok(await waitSeq(bob, 4))
    assert.equal(lastState(bob).by.clientId, second.id, '조작 주체는 지금 방에 있는 연결')
    assert.equal(lastState(bob).track.trackId, next)
    assert.ok(!states(first).some(s => s.seq >= 3), '빠진 연결에는 보내지 않는다')
  })
})

describe('backing track — storage and deletion', () => {
  it('deletes the uploaded object on replace, on unload and when the room empties', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const bob = await performer(r, 'bob', 2)
    const first = await load(r, 'alice')
    const second = await load(r, 'bob', OK2)
    const key = (id: string) => `${ENV}/${r.service.bootId}/${ROOM}/${id}/mix.ogg`
    assert.ok(await waitFor(() => !r.tracks.objects.has(key(first))), '교체된 곡을 지운다')
    assert.ok(r.tracks.objects.has(key(second)))
    assert.deepEqual(r.gate.referencedUploadKeys(), [key(second)])

    alice.send({ type: 'backing-control', trackId: second, op: 'unload' })
    assert.ok(await waitFor(() => r.tracks.objects.size === 0), '내린 곡을 지운다')

    const third = await load(r, 'alice')
    // 기록 곡으로 바꿔도 올린 곡은 지운다
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 201)
    assert.ok(await waitFor(() => !r.tracks.objects.has(key(third))))

    const fourth = await load(r, 'bob')
    alice.send({ type: 'leave' })
    await sleep(60)
    assert.ok(r.tracks.objects.has(key(fourth)), '사람이 남아 있으면 그대로')
    bob.send({ type: 'leave' })
    assert.ok(await waitFor(() => r.tracks.objects.size === 0), '방이 비면 지운다')
    assert.equal(r.gate.current(ROOM), null)
    assert.ok(!r.stems.calls.some(c => c.op === 'delete'), '기록 곡의 원본은 건드리지 않는다')

    // 빈 방에 다시 들어오면 seq가 1부터다(상태가 지워졌다)
    const again = await performer(r, 'alice', 5)
    await load(r, 'alice')
    assert.ok(await waitSeq(again, 1))
  })

  it('a failing delete is only logged; the hourly sweep removes it later', async () => {
    const r = await rig()
    const alice = await performer(r, 'alice', 1)
    const first = await load(r, 'alice')
    const realDelete = r.tracks.adapter.delete
    r.tracks.adapter.delete = async () => { throw new Error('storage down') }
    const second = await load(r, 'alice', OK2)
    assert.ok(await waitSeq(alice, 2), '삭제가 실패해도 곡은 바뀐다')
    await sleep(40)
    assert.equal(r.tracks.objects.size, 2)
    r.tracks.adapter.delete = realDelete

    assert.equal(await r.service.sweepOrphans(), 0, '2시간이 안 된 객체는 둔다')
    r.clock.now += BACKING_ORPHAN_AGE_MS + 1
    assert.equal(await r.service.sweepOrphans(), 1)
    assert.deepEqual([...r.tracks.objects.keys()], [`${ENV}/${r.service.bootId}/${ROOM}/${second}/mix.ogg`], '메모리가 가리키는 곡은 남는다')
    assert.ok(first !== second)
  })

  it('startup and hourly sweeps never touch other environments', async () => {
    const r = await rig({ bootId: 'boot-now' })
    await performer(r, 'alice', 1)
    const trackId = await load(r, 'alice')
    const mine = `${ENV}/boot-now/${ROOM}/${trackId}/mix.ogg`
    const body = { body: Buffer.from('x') }
    const others = [
      `prod/boot-a/${ROOM}/t1/mix.ogg`, // 운영
      `prod/boot-now/${ROOM}/t2/mix.ogg`, // 다른 환경인데 bootId가 우연히 같음
      `${ENV}-2/boot-a/${ROOM}/t3/mix.ogg`, // 이름이 내 환경으로 시작하는 다른 환경
      `dev-1a2b3c4d/boot-b/${ROOM}/t4/mix.ogg`,
    ]
    const stale = [`${ENV}/boot-old/${ROOM}/t5/mix.ogg`, `${ENV}/boot-older/${ROOM2}/t6/mix.ogg`]
    const orphan = `${ENV}/boot-now/${ROOM2}/t7/mix.ogg` // 내 프로세스 접두사인데 메모리가 모른다
    for (const k of [...others, ...stale, orphan]) r.tracks.objects.set(k, body)

    assert.equal(await r.service.sweepStartup(), 2)
    assert.deepEqual([...r.tracks.objects.keys()].sort(), [...others, mine, orphan].sort(), '시작 청소: 내 환경의 옛 bootId만')

    r.clock.now += BACKING_ORPHAN_AGE_MS + 1
    assert.equal(await r.service.sweepOrphans(), 1)
    assert.deepEqual([...r.tracks.objects.keys()].sort(), [...others, mine].sort(), '매시 청소: 내 프로세스 접두사의 고아만')

    // 삭제 함수는 다른 환경의 key를 받지 않는다
    await assert.rejects(r.service.deleteObject(others[0]), /outside this environment/)
    await assert.rejects(r.service.deleteObject(others[2]), /outside this environment/)
    assert.ok(r.tracks.objects.has(others[0]) && r.tracks.objects.has(others[2]))
    // 지운 호출을 전부 봐도 다른 환경의 key가 없다
    const deleted = r.tracks.calls.filter(c => c.op === 'delete').flatMap(c => c.arg as string[])
    assert.ok(deleted.length >= 3 && deleted.every(k => k.startsWith(`${ENV}/`)))
  })

  it('a storage that cannot list (missing bucket): sweeps survive, uploads are refused before the body until it works', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    const realList = r.tracks.adapter.list
    r.tracks.adapter.list = async () => { throw new Error('Bucket not found') }
    assert.equal(await r.service.sweepStartup(), 0)
    assert.equal(await r.service.sweepOrphans(), 0)
    const res = await upload(r, 'alice', ROOM, fixture(OK))
    assert.equal(res.status, 503)
    assert.equal(await code(res), 'backing-storage-unavailable')
    assert.equal((await fromStems(r, 'alice', ROOM, { separationId: SEP_OWN })).status, 201, '기록 곡은 된다')
    // 버킷이 생긴 뒤 매시 청소가 성공하면 다시 받는다
    r.tracks.adapter.list = realList
    assert.equal(await r.service.sweepOrphans(), 0)
    assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)

    // 올리기 상태는 /health에서 보인다(시작 로그를 못 봐도)
    const health = async (x: Rig) => ((await (await fetch(`${x.http}/health`)).json()) as { status: string; backingUploads: string })
    assert.deepEqual([(await health(r)).status, (await health(r)).backingUploads], ['ok', 'on'])
    r.tracks.adapter.list = async () => { throw new Error('down') }
    await r.service.sweepStartup()
    assert.equal((await health(r)).backingUploads, 'off:unreachable')
    assert.equal((await health(await rig({ env: null }))).backingUploads, 'off:no-env')
    assert.equal((await health(await rig({ publicBase: 'https://files.example' }))).backingUploads, 'off:public-storage')

    const none = await rig({ storage: null })
    assert.equal((await health(none)).backingUploads, 'off:no-storage')
    assert.equal(await none.service.sweepStartup(), 0)
    assert.equal(none.service.hasStorage, false)
    assert.equal(none.service.uploadsOff, 'no-storage')
  })
})

describe('backing track — startup sweep retry', () => {
  it('retries a failed startup sweep soon with backoff, and uploads come back without waiting for the hourly sweep', async () => {
    const r = await rig()
    await performer(r, 'alice', 1)
    const realList = r.tracks.adapter.list
    const at: number[] = []
    const t0 = Date.now()
    let failures = 3 // 처음 세 번은 실패(일시적인 네트워크 오류)
    r.tracks.adapter.list = async prefix => {
      at.push(Date.now() - t0)
      if (failures-- > 0) throw new Error('fetch failed')
      return realList(prefix)
    }
    r.tracks.objects.set(`${ENV}/boot-old/${ROOM}/t/mix.ogg`, { body: Buffer.from('x') })
    const stop = scheduleBackingSweeps(r.service, 40, 6) // 40 → 80 → 160 ms
    try {
      assert.ok(await waitFor(() => at.length >= 1))
      assert.equal(r.service.isReachable(), false)
      assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 503, '닿지 않는 동안은 본문 전에 503')
      assert.ok(await waitFor(() => r.service.isReachable(), 3000), '다시 해 봐서 성공하면 켜진다')
      assert.equal(at.length, 4)
      assert.ok(at[3] - at[2] > at[1] - at[0], `간격이 늘어난다: ${at}`)
      assert.ok(!r.tracks.objects.has(`${ENV}/boot-old/${ROOM}/t/mix.ogg`), '성공한 시도가 시작 청소를 마친다')
      assert.equal((await upload(r, 'alice', ROOM, fixture(OK))).status, 201)
      await sleep(400)
      assert.equal(at.length, 4, '성공한 뒤에는 다시 하지 않는다')
    } finally {
      stop()
    }
    // 계속 실패하면 정해진 횟수에서 멈춘다(그 뒤는 매시 청소)
    const dead = await rig()
    let tries = 0
    dead.tracks.adapter.list = async () => { tries++; throw new Error('Bucket not found') }
    const stopDead = scheduleBackingSweeps(dead.service, 5, 3)
    await sleep(300)
    stopDead()
    assert.equal(tries, 4, '처음 1번 + 다시 3번')
  })
})

describe('ROOM_TRACKS_ENV — environment prefix', () => {
  it('production without it still starts: no prefix (uploads off) and one warning', () => {
    for (const env of [{ NODE_ENV: 'production' }, { NODE_ENV: 'production', ROOM_TRACKS_ENV: '  ' }]) {
      const got = resolveRoomTracksEnv(env, 'host-a')
      assert.equal(got.env, null, '운영이 개발 접두사로 조용히 돌지 않는다')
      assert.match(got.warning!, /ROOM_TRACKS_ENV is not set/)
      assert.match(got.warning!, /uploads are disabled/)
    }
    assert.deepEqual(resolveRoomTracksEnv({ NODE_ENV: 'production', ROOM_TRACKS_ENV: 'prod' }, 'host-a'), { env: 'prod', warning: null })
  })

  it('malformed values never become a storage key segment (no prefix, warning, no throw)', () => {
    for (const bad of ['Prod', 'a/b', '..', 'a b', 'x'.repeat(33), 'prod_1', 'ünï']) {
      for (const NODE_ENV of ['production', 'development', undefined]) {
        const got = resolveRoomTracksEnv({ NODE_ENV, ROOM_TRACKS_ENV: bad }, 'h')
        assert.equal(got.env, null, bad)
        assert.match(got.warning!, /must match/, bad)
      }
    }
    assert.deepEqual(resolveRoomTracksEnv({ ROOM_TRACKS_ENV: ' staging-2 ' }, 'h'), { env: 'staging-2', warning: null })
  })

  it('defaults to dev-<8 hex of host name + port> outside production', () => {
    const a = resolveRoomTracksEnv({}, 'host-a')
    assert.match(a.env!, /^dev-[0-9a-f]{8}$/)
    assert.equal(a.warning, null)
    assert.equal(resolveRoomTracksEnv({ NODE_ENV: 'development', PORT: '8080' }, 'host-a').env, a.env, '같은 호스트·포트는 같은 접두사')
    assert.notEqual(resolveRoomTracksEnv({}, 'host-b').env, a.env)
    assert.notEqual(resolveRoomTracksEnv({ PORT: '8081' }, 'host-a').env, a.env, '한 PC의 두 서버(포트가 다름)는 겹치지 않는다')
    assert.notEqual(newRoomTracksBootId(), newRoomTracksBootId())
    assert.match(newRoomTracksBootId(), /^[0-9a-f]{16}$/)
  })

  it('start-up does not depend on it: index.ts never throws on it and the deploy workflow has no preflight for it', () => {
    const index = readFileSync(join(__dirname, '..', 'src', 'index.ts'), 'utf8')
    assert.match(index, /^const roomTracksEnv = resolveRoomTracksEnv\(\)$/m)
    assert.match(index, /uploadsOff === 'no-env'\) console\.warn\(roomTracksEnv\.warning\)/, '경고 한 번')
    const resolver = readFileSync(join(__dirname, '..', 'src', 'lib', 'roomTracksEnv.ts'), 'utf8')
    assert.ok(!/\bthrow\b(?! *하지)/.test(resolver.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'resolveRoomTracksEnv는 throw하지 않는다')
    const workflow = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'deploy-server.yml'), 'utf8')
    assert.ok(!workflow.includes('ROOM_TRACKS_ENV'), '배포가 이 값(과 버킷 승인)에 묶이지 않는다')
  })
})

// 형식만 맞춘 가짜 어댑터가 실제 인터페이스를 따르는지(컴파일 확인용)
const _adapter: StorageAdapter = memoryStorage('room-tracks').adapter
void _adapter
