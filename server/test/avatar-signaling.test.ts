/**
 * 연주자 프로필 사진의 시그널링 (P2-32 S1, 설계 docs/overhaul/performer-display-design.md 3절·6절 "사진").
 *
 * - 신원: 사진 주소는 검증기가 준 값(app_metadata)뿐 — join·start-performing·auth에 실어 보낸 avatarUrl·photoUrl·userId는 무시,
 *   익명·개발 모드는 없음, 남의 폴더·http·javascript:·data:·513자·상대 경로는 사진 없음
 * - 전달: 연주 중인 사람만 room-state·participant-joined·performer-updated에 실림. 로그인 관람자·연주하지 않는 방장의 주소는
 *   익명 관람자가 받는 기록 전체에 없음. 중단·내려짐 뒤에는 안 실림. 세션 재개·재인증·승격 뒤 유지
 * - 바뀜: 올리기·지우기 알림 → 연주 중이면 방 전원에게 participant-updated, 아니면 아무것도 안 감. 검증 캐시·진행 중 조회의 옛 값이
 *   되살아나지 않음. 사진 라우트(HTTP) → 같은 서버의 시그널링까지
 * 부정 확인("오지 않았다")은 표식 메시지(wsSettle)로 앞선 처리가 끝났음을 확인한 뒤 inbox를 본다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app'
import { AVATAR_URL_MAX_LENGTH, avatarUrlBases, avatarUrlWarning, avatarViewUrl, safeAvatarUrl } from '../src/lib/avatarStorage'
import { photoUrlOf, supabaseTokenVerifier, type VerifiedUser } from '../src/lib/auth'
import { wsProfilePhotoChanged } from '../src/services/wsService'
import { PHOTO_RECORD_TTL_MS, createProfilePhotos } from '../src/signaling/profilePhoto'
import { participantOf } from '../src/signaling/registry'
import type { ProfilePhotoMetadata } from '../src/services/profilePhotoService'
import type { StorageAdapter } from '../src/storage/types'
import type { Client } from '../src/signaling/types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { memoryStorage } from './fakes/memoryStorage'
import { bearer, sleep, verified, type TestClient } from './helpers'
import { PROBE_ROOM, settle, settleAll } from './wsSettle'
import { wsHarness } from './wsHarness'

const h = wsHarness()

const photo = (userId: string, file = 'a.webp') => `https://cdn.test/avatars/${userId}/${file}`

/** 계정 → 사진 주소(검증기가 돌려주는 app_metadata 값). 시험이 바꿔 가며 쓴다 */
function startWs(opts: { env?: Record<string, string>; hasBackend?: boolean } = {}) {
  const photos = new Map<string, string | null>()
  /** 'slow:<user>' 토큰은 여기에 풀어 줄 함수를 넣고 기다린다 */
  const gates: (() => void)[] = []
  let roomSeq = 0
  const verifyToken = async (token: string): Promise<VerifiedUser | null> => {
    const [kind, user] = token.split(':')
    // 검증을 시작한 시점의 값을 읽는다(진행 중 조회가 옛 값을 들고 끝나는 경우를 만든다)
    const seen = photos.get(user) ?? null
    if (kind === 'slow') await new Promise<void>(r => gates.push(r))
    return kind === 'tok' || kind === 'slow' ? verified(user, seen) : null
  }
  return h.startWsServer({
    env: opts.env,
    limits: { msgBurst: 1000, msgPerSec: 1000, joinBurst: 1000, joinPerSec: 1000, authBurst: 100, authIpBurst: 1000, maxConnectionsPerIp: 1000, maxAnonymousPerIpPerRoom: 100, resumeGraceMs: 2000 },
    deps: {
      hasBackend: opts.hasBackend ?? true,
      verifyToken,
      fetchRoomMeta: async (roomId) => (roomId === PROBE_ROOM ? null : { hostId: 'host', freeJoin: true }),
    },
  }).then(s => ({ ...s, photos, gates, room: () => `room-${++roomSeq}` }))
}

async function enter(url: string, token: string | null, roomId: string, extra: Record<string, unknown> = {}): Promise<TestClient> {
  const c = await h.client(url)
  c.send(token ? { type: 'auth', accessToken: token, ...extra } : { type: 'auth' })
  c.send({ type: 'join', roomId, ...extra })
  await settle(c)
  return c
}

async function perform(c: TestClient, others: TestClient[], extra: Record<string, unknown> = {}) {
  c.send({ type: 'start-performing', instrument: 'guitar', ...extra })
  await settleAll(c, others)
}

const lastOf = (c: TestClient, pred: (m: any) => boolean) => c.inbox.filter(pred).at(-1)
const performerUpdate = (c: TestClient, of: TestClient) => lastOf(c, m => m.type === 'performer-updated' && m.oderId === of.id)
const roomState = (c: TestClient) => lastOf(c, m => m.type === 'room-state')
const participant = (c: TestClient, of: TestClient) => roomState(c).participants.find((p: any) => p.oderId === of.id)
const photoUpdates = (c: TestClient) => c.inbox.filter(m => m.type === 'participant-updated')

describe('safeAvatarUrl (3.2절)', () => {
  const UID = '11111111-2222-3333-4444-555555555555'
  const OTHER = '99999999-2222-3333-4444-555555555555'

  it('avatarViewUrl이 만드는 두 모양을 받는다 — 저장소 공개 주소, 서버 경유 주소', () => {
    const key = `${UID}/1700000000000-abc.webp`
    const pub = avatarViewUrl(memoryStorage('avatars', { publicBase: 'https://cdn.test' }).adapter, key)
    const viaServer = avatarViewUrl(memoryStorage('avatars').adapter, key, 'https://api.test/')
    assert.equal(pub, `https://cdn.test/avatars/${key}`)
    assert.equal(viaServer, `https://api.test/api/storage/avatars/${key}`)
    assert.equal(safeAvatarUrl(pub, UID), pub)
    assert.equal(safeAvatarUrl(viaServer, UID), viaServer)
    const supabase = `https://x.supabase.co/storage/v1/object/public/avatars/${key}`
    assert.equal(safeAvatarUrl(supabase, UID), supabase)
  })

  it('남의 폴더·http·javascript:·data:·513자·상대 경로·문자열 아님 → 사진 없음', () => {
    const prefix = `https://cdn.test/avatars/${UID}/`
    const ok = `${prefix}a.webp`
    const cases: [string, unknown][] = [
      ['남의 폴더', `https://cdn.test/avatars/${OTHER}/a.webp`],
      ['폴더가 중간에만 있다', `https://cdn.test/avatars/${UID}/x/../../${OTHER}/a.webp`],
      ['사용자 폴더 아래 한 단계가 아니다', `https://cdn.test/avatars/${UID}/sub/a.webp`],
      ['파일 없음', `https://cdn.test/avatars/${UID}/`],
      ['avatars 폴더가 아니다', `https://cdn.test/post-images/${UID}/a.webp`],
      ['쿼리에만 있다', `https://evil.test/x?u=/avatars/${UID}/a.webp`],
      ['http', `http://cdn.test/avatars/${UID}/a.webp`],
      ['javascript:', `javascript:alert(1)//avatars/${UID}/a.webp`],
      ['data:', `data:image/png;base64,AAAA/avatars/${UID}/a.webp`],
      ['계정 정보가 든 주소', `https://user:pw@cdn.test/avatars/${UID}/a.webp`],
      ['513자', `${prefix}${'f'.repeat(AVATAR_URL_MAX_LENGTH + 1 - prefix.length)}`],
      ['상대 경로(PUBLIC_API_URL 없음)', avatarViewUrl(memoryStorage('avatars').adapter, `${UID}/a.webp`, '')],
      ['빈 문자열', ''],
      ['문자열 아님', { href: ok }],
      ['null', null],
    ]
    for (const [name, url] of cases) assert.equal(safeAvatarUrl(url, UID), null, name)
    assert.equal((cases[10][1] as string).length, AVATAR_URL_MAX_LENGTH + 1, '513자 경우의 길이')
    const longest = `${prefix}${'f'.repeat(AVATAR_URL_MAX_LENGTH - prefix.length)}`
    assert.equal(longest.length, AVATAR_URL_MAX_LENGTH)
    assert.equal(safeAvatarUrl(longest, UID), longest, '512자는 받는다')
    assert.equal(safeAvatarUrl(ok, ''), null, 'userId 없음')
  })

  it('우회 주소(PR #373 리뷰 Low-1): 공백·제어 문자·역슬래시·쿼리·프래그먼트·계정 정보·인코딩된 슬래시 → 사진 없음', () => {
    const base = `https://cdn.test/avatars/${UID}`
    const cases: [string, string][] = [
      ['앞 공백', ` ${base}/x.webp`],
      ['뒤 공백', `${base}/x.webp `],
      ['탭', `${base}/x\t.webp`],
      ['줄바꿈(파서가 지운다)', `https://cdn.test/ava\ntars/${UID}/x.webp`],
      ['CR', `${base}/x.webp\r`],
      ['NUL', `${base}/x.webp\u0000`],
      ['DEL', `${base}/x.webp\u007f`],
      ['C1 제어 문자', `${base}/x\u0085.webp`],
      ['줄 구분자(U+2028)', `${base}/x\u2028.webp`],
      ['NBSP', `${base}/x\u00a0.webp`],
      ['역슬래시(파서가 /로 읽는다)', `https:\\\\cdn.test\\avatars\\${UID}\\x.webp`],
      ['파일 이름 안의 역슬래시', `${base}/..\\x.webp`],
      ['쿼리', `${base}/x.webp?redirect=https://evil.test`],
      ['빈 쿼리', `${base}/x.webp?`],
      ['프래그먼트', `${base}/x.webp#frag`],
      ['빈 프래그먼트', `${base}/x.webp#`],
      ['계정 정보(user)', `https://user@cdn.test/avatars/${UID}/x.webp`],
      ['계정 정보(user:pw)', `https://user:pw@cdn.test/avatars/${UID}/x.webp`],
      ['호스트처럼 보이는 계정 정보', `https://cdn.test@evil.test/avatars/${UID}/x.webp`],
      ['인코딩된 슬래시로 남의 폴더', `${base}/..%2F${OTHER}%2Fx.webp`],
      ['인코딩된 슬래시(소문자)로 다른 버킷', `${base}/..%2f..%2f..%2fother-bucket%2fx`],
      ['인코딩된 역슬래시', `${base}/..%5C${OTHER}%5Cx.webp`],
      ['인코딩된 점', `${base}/%2e%2e/x.webp`],
      ['앞 경로의 인코딩된 슬래시', `https://cdn.test/a%2Fb/avatars/${UID}/x.webp`],
      ['그 밖의 인코딩(파일 이름)', `${base}/x%20y.webp`],
      ['파일 이름의 @', `${base}/a@b.webp`],
      ['파일 이름의 콜론', `${base}/a:b.webp`],
      ['파일 이름의 세미콜론 매개변수', `${base}/x.webp;v=1`],
      ['숨은 파일(점으로 시작)', `${base}/.x`],
      ['이중 인코딩', `${base}/..%252F${OTHER}%252Fx.webp`],
    ]
    for (const [name, url] of cases) assert.equal(safeAvatarUrl(url, UID), null, name)
  })

  it('정규화된 주소를 돌려준다: 검사한 것과 방에 나가는 글자가 같다', () => {
    const plain = `https://cdn.test/avatars/${UID}/1700000000000-abc_DEF.9.webp`
    assert.equal(safeAvatarUrl(plain, UID), plain, '서버가 만든 주소는 그대로')
    // 파서가 고쳐 읽는 것(대문자 호스트·기본 포트·점 마디)은 고친 꼴로 나간다
    assert.equal(safeAvatarUrl(`HTTPS://CDN.Test:443/avatars/${OTHER}/../${UID}/x.webp`, UID), `https://cdn.test/avatars/${UID}/x.webp`)
    assert.equal(safeAvatarUrl(`https://cdn.test/./avatars/${UID}/x.webp`, UID), `https://cdn.test/avatars/${UID}/x.webp`)
    // 점 마디로 남의 폴더가 되는 주소는 고친 꼴로 검사해 거른다
    assert.equal(safeAvatarUrl(`https://cdn.test/avatars/${UID}/../${OTHER}/x.webp`, UID), null)
    assert.equal(safeAvatarUrl(`https://cdn.test/avatars/${UID}/x/..`, UID), null)
  })

  it('호스트(리뷰 Low-2): bases가 있으면 avatarViewUrl이 만들 수 있는 주소만', () => {
    const key = `${UID}/1700000000000-abc.webp`
    const pub = memoryStorage('avatars', { publicBase: 'https://cdn.test' }).adapter
    const legacy = memoryStorage('avatars', { publicBase: 'https://x.supabase.co/storage/v1/object/public' }).adapter
    const priv = memoryStorage('avatars').adapter
    const bases = avatarUrlBases([pub, legacy, priv, null], 'https://api.test/')
    assert.deepEqual(bases, ['https://cdn.test/avatars/', 'https://x.supabase.co/storage/v1/object/public/avatars/', 'https://api.test/api/storage/avatars/'])
    // avatarViewUrl이 만든 주소는 통과한다(공개 주소·예전 공개 주소·서버 경유)
    for (const url of [avatarViewUrl(pub, key), avatarViewUrl(legacy, key), avatarViewUrl(priv, key, 'https://api.test')]) {
      assert.equal(safeAvatarUrl(url, UID, { bases }), url)
    }
    const rejected: [string, string][] = [
      ['다른 호스트', `https://evil.example/avatars/${key}`],
      ['비슷한 호스트', `https://cdn.test.evil.example/avatars/${key}`],
      ['다른 포트', `https://cdn.test:8443/avatars/${key}`],
      ['앞 경로가 다르다(pending)', `https://cdn.test/pending/avatars/${key}`],
      ['서버 경유 꼴인데 다른 앞 경로', `https://api.test/x/api/storage/avatars/${key}`],
      ['공개 주소 호스트에 서버 경유 경로', `https://cdn.test/api/storage/avatars/${key}`],
    ]
    for (const [name, url] of rejected) {
      assert.equal(safeAvatarUrl(url, UID, { bases }), null, name)
      assert.equal(safeAvatarUrl(url, UID), url, `${name}: bases 없이는 경로만 본다`)
      assert.equal(safeAvatarUrl(url, UID, { bases: [] }), url, `${name}: 빈 목록도 같다`)
    }
    assert.equal(safeAvatarUrl(avatarViewUrl(pub, `${OTHER}/a.webp`), UID, { bases }), null, '남의 폴더는 여전히 거른다')

    // 얻을 것이 없으면 빈 목록(호스트를 보지 않는다). 상대 경로·잘못된 값은 base가 아니다
    assert.deepEqual(avatarUrlBases([priv, null], ''), [])
    assert.deepEqual(avatarUrlBases([], '   '), [])
    assert.deepEqual(avatarUrlBases([], 'not a url'), [])
    assert.deepEqual(avatarUrlBases([pub, pub], 'https://api.test'), ['https://cdn.test/avatars/', 'https://api.test/api/storage/avatars/'], '겹치면 하나')
  })

  it('http는 로컬 개발 서버(allowHttp)에서만', () => {
    const local = `http://localhost:8080/api/storage/avatars/${UID}/a.webp`
    assert.equal(safeAvatarUrl(local, UID), null)
    assert.equal(safeAvatarUrl(local, UID, { allowHttp: true }), local)
    assert.equal(safeAvatarUrl(`ftp://localhost/avatars/${UID}/a.webp`, UID, { allowHttp: true }), null)
  })

  it('시작 경고: 공개 주소 없는 저장소 + PUBLIC_API_URL 없음일 때만', () => {
    const priv = memoryStorage('avatars').adapter
    const pub = memoryStorage('avatars', { publicBase: 'https://cdn.test' }).adapter
    assert.match(avatarUrlWarning(priv, '') ?? '', /PUBLIC_API_URL is not set/)
    assert.match(avatarUrlWarning(priv, '   ') ?? '', /PUBLIC_API_URL/)
    assert.equal(avatarUrlWarning(priv, 'https://api.test'), null)
    assert.equal(avatarUrlWarning(pub, ''), null)
    assert.equal(avatarUrlWarning(null, ''), null)
  })
})

describe('검증기: 사진 주소는 app_metadata에서만 (3.1절)', () => {
  it('app_metadata.profile_photo_url만 읽고 user_metadata는 읽지 않는다', async () => {
    assert.equal(photoUrlOf({ app_metadata: { profile_photo_url: 'https://a/b' } }), 'https://a/b')
    assert.equal(photoUrlOf({ app_metadata: { profile_photo_url: 42 } }), null)
    assert.equal(photoUrlOf({ app_metadata: {} }), null)
    assert.equal(photoUrlOf({}), null)

    const users: Record<string, unknown> = {
      both: { id: 'u1', app_metadata: { profile_photo_url: 'https://server/avatars/u1/a.webp' }, user_metadata: { profile_photo_url: 'https://evil/avatars/u1/x.webp', avatar_url: 'https://evil/2' } },
      userOnly: { id: 'u2', app_metadata: { provider: 'email' }, user_metadata: { profile_photo_url: 'https://evil/avatars/u2/x.webp', profile_photo: 'data:image/png;base64,AAAA' } },
    }
    const client = { auth: { getUser: async (token: string) => (users[token] ? { data: { user: users[token] }, error: null } : { data: { user: null }, error: new Error('bad') }) } }
    const verify = supabaseTokenVerifier(client as unknown as SupabaseClient)
    assert.deepEqual(await verify('both'), { userId: 'u1', photoUrl: 'https://server/avatars/u1/a.webp' })
    assert.deepEqual(await verify('userOnly'), { userId: 'u2', photoUrl: null })
    assert.equal(await verify('nobody'), null)
  })
})

describe('사진 — 신원 (서버는 클라이언트가 보낸 값을 믿지 않는다)', () => {
  it('검증기가 준 주소만 붙는다: auth·join·start-performing에 실은 avatarUrl·photoUrl·userId는 무시', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice'))
    const watcher = await enter(s.url, null, room)
    const fake = { avatarUrl: photo('alice', 'evil.webp'), photoUrl: photo('alice', 'evil.webp'), userId: 'alice', isHost: true, participant: { avatarUrl: photo('alice', 'evil.webp') } }
    // alice: 사진이 있다 — 거짓 값을 실어도 서버 값이 간다
    const alice = await enter(s.url, 'tok:alice', room, fake)
    await perform(alice, [watcher], fake)
    assert.equal(performerUpdate(watcher, alice).avatarUrl, photo('alice'))
    // bob: 사진이 없다 — 자기 폴더처럼 보이는 주소도, alice의 userId도 통하지 않는다
    const bobFake = { ...fake, avatarUrl: photo('bob'), photoUrl: photo('bob') }
    const bob = await enter(s.url, 'tok:bob', room, bobFake)
    await perform(bob, [watcher, alice], bobFake)
    assert.equal(performerUpdate(watcher, bob).isPerforming, true)
    assert.ok(!('avatarUrl' in performerUpdate(watcher, bob)))
    // 늦게 들어온 사람의 room-state도 같다
    const late = await enter(s.url, null, room)
    assert.equal(participant(late, alice).avatarUrl, photo('alice'))
    assert.ok(!('avatarUrl' in participant(late, bob)))
    assert.ok(!JSON.stringify([watcher.inbox, late.inbox, alice.inbox]).includes('evil.webp'))
  })

  it('모양이 틀린 주소(남의 폴더·http·javascript:·data:·513자·상대 경로)는 사진 없음', async () => {
    const s = await startWs()
    const room = s.room()
    const watcher = await enter(s.url, null, room)
    const bad: Record<string, string> = {
      other: photo('someone-else'),
      http: `http://cdn.test/avatars/http/a.webp`,
      js: 'javascript:alert(1)//avatars/js/a.webp',
      data: 'data:image/png;base64,AAAA/avatars/data/a.webp',
      long: `https://cdn.test/avatars/long/${'f'.repeat(600)}`,
      relative: '/api/storage/avatars/relative/a.webp',
    }
    for (const [user, url] of Object.entries(bad)) {
      s.photos.set(user, url)
      const c = await enter(s.url, `tok:${user}`, room)
      await perform(c, [watcher])
      assert.equal(performerUpdate(watcher, c).isPerforming, true, user)
      assert.ok(!('avatarUrl' in performerUpdate(watcher, c)), user)
      c.send({ type: 'leave' })
      await settleAll(c, [watcher])
    }
    assert.ok(!watcher.inbox.some(m => JSON.stringify(m).includes('avatarUrl')))
  })

  it('익명·개발 모드는 사진이 없다', async () => {
    const s = await startWs({ env: { NODE_ENV: 'development', ALLOW_INSECURE_WS: '1' }, hasBackend: false })
    const room = s.room()
    s.photos.set('dev', photo('dev'))
    const watcher = await h.client(s.url)
    watcher.send({ type: 'auth' })
    watcher.send({ type: 'join', roomId: room })
    await watcher.waitFor(m => m.type === 'room-state')
    const dev = await h.client(s.url)
    dev.send({ type: 'auth', accessToken: 'tok:dev', userId: 'dev', avatarUrl: photo('dev') })
    dev.send({ type: 'join', roomId: room, avatarUrl: photo('dev') })
    dev.send({ type: 'start-performing', instrument: 'guitar', avatarUrl: photo('dev') })
    assert.ok(await watcher.waitFor(m => m.type === 'performer-updated' && m.oderId === dev.id && m.isPerforming === true))
    assert.ok(!('avatarUrl' in performerUpdate(watcher, dev)))
    assert.ok(!JSON.stringify(watcher.inbox).includes('avatarUrl'))
  })
})

describe('사진 — 전달 (연주 중인 사람에게만)', () => {
  it('연주자만 실린다: 로그인 관람자·연주하지 않는 방장의 주소는 익명 관람자가 받는 기록 전체에 없다', async () => {
    const s = await startWs()
    const room = s.room()
    for (const u of ['host', 'viewer', 'player']) s.photos.set(u, photo(u))
    // 익명 관람자가 처음부터 끝까지 본다
    const anon = await enter(s.url, null, room)
    const host = await enter(s.url, 'tok:host', room)
    const viewer = await enter(s.url, 'tok:viewer', room)
    const player = await enter(s.url, 'tok:player', room)
    const all = [anon, host, viewer, player]
    await perform(player, all)

    assert.equal(roomState(host).isHost, true)
    assert.equal(performerUpdate(anon, player).avatarUrl, photo('player'), 'performer-updated(true)에 실린다')
    const late = await enter(s.url, null, room)
    assert.equal(participant(late, player).avatarUrl, photo('player'), 'room-state에 실린다')
    assert.ok(!('avatarUrl' in participant(late, host)), '연주하지 않는 방장')
    assert.ok(!('avatarUrl' in participant(late, viewer)), '로그인 관람자')
    // participant-joined: 입장하는 순간에는 연주 중이 아니다 — 주소가 없다
    for (const c of [host, viewer, player]) {
      const joined = lastOf(anon, m => m.type === 'participant-joined' && m.participant.oderId === c.id)
      assert.ok(joined && !('avatarUrl' in joined.participant))
    }

    // 중단: performer-updated(false)에는 싣지 않고, 그 뒤 room-state에도 없다
    player.send({ type: 'stop-performing' })
    await settleAll(player, [...all, late])
    assert.deepEqual(Object.keys(performerUpdate(anon, player)).sort(), ['from', 'isPerforming', 'nickname', 'oderId', 'type'])
    const afterStop = await enter(s.url, null, room)
    assert.ok(!JSON.stringify(roomState(afterStop)).includes('avatarUrl'))

    // 방장이 연주를 시작하면 그때부터 방장 사진이 간다. 방장이 player를 내리면(내려짐) 다시 안 실린다
    await perform(host, all)
    assert.equal(performerUpdate(anon, host).avatarUrl, photo('host'))
    await perform(player, all)
    host.send({ type: 'demote-performer', targetId: player.id })
    await settleAll(host, all)
    assert.equal(performerUpdate(anon, player).isPerforming, false)
    assert.ok(!('avatarUrl' in performerUpdate(anon, player)))
    const afterDemote = await enter(s.url, null, room)
    assert.ok(!('avatarUrl' in participant(afterDemote, player)))
    assert.equal(participant(afterDemote, host).avatarUrl, photo('host'))

    // 익명 관람자가 받은 모든 메시지에 로그인 관람자의 주소(계정 ID가 든 값)는 한 번도 없다
    for (const c of [anon, late, afterStop, afterDemote]) {
      assert.ok(!JSON.stringify(c.inbox).includes(photo('viewer')), '로그인 관람자의 주소')
      assert.ok(!JSON.stringify(c.inbox).includes('/avatars/viewer/'))
    }
    // 방장의 주소는 방장이 연주를 시작하기 전에는 없었다
    const hostStart = anon.inbox.findIndex(m => m.type === 'performer-updated' && m.oderId === host.id && m.isPerforming === true)
    assert.ok(hostStart > 0 && !JSON.stringify(anon.inbox.slice(0, hostStart)).includes(photo('host')))
  })

  it('participantOf: 연주 중이고 사진이 있을 때만 필드가 있다(없으면 기존 모양 그대로)', () => {
    const c = (isPerforming: boolean, avatarUrl?: string) =>
      ({ id: 'c', member: { nickname: 'N', isHost: true, avatarUrl }, perform: { isPerforming, instrument: 'bass' } }) as unknown as Client
    const base = { oderId: 'c', nickname: 'N', instrument: 'bass', isHost: true }
    assert.deepEqual(participantOf(c(true, 'https://x/avatars/u/a')), { ...base, isPerforming: true, avatarUrl: 'https://x/avatars/u/a' })
    assert.deepEqual(participantOf(c(false, 'https://x/avatars/u/a')), { ...base, isPerforming: false })
    assert.deepEqual(participantOf(c(true)), { ...base, isPerforming: true })
    assert.deepEqual(Object.keys(participantOf(c(true))), ['oderId', 'nickname', 'instrument', 'isPerforming', 'isHost'])
  })

  it('세션 재개·재인증 뒤에도 유지된다(바뀌지 않았으면 participant-updated 없음)', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice'))
    const watcher = await enter(s.url, 'tok:w', room)
    const alice = await enter(s.url, 'tok:alice', room)
    await perform(alice, [watcher])

    // 재인증(같은 사용자)
    alice.send({ type: 'auth', accessToken: 'tok:alice' })
    await settleAll(alice, [watcher])
    // 세션 재개: 소켓이 끊기고 같은 clientId로 다시 붙는다
    alice.ws.terminate()
    await sleep(50)
    const again = await h.client(s.url)
    again.send({ type: 'auth', accessToken: 'tok:alice', resumeClientId: alice.id, avatarUrl: photo('alice', 'evil.webp') })
    assert.ok(await again.waitFor(m => m.type === 'welcome' && m.resumed === true))
    await settleAll(again, [watcher])

    assert.deepEqual(photoUpdates(watcher), [], '바뀌지 않았으면 알리지 않는다')
    assert.deepEqual(photoUpdates(again), [])
    const late = await enter(s.url, null, room)
    assert.equal(late.inbox.find(m => m.type === 'room-state').participants.find((p: any) => p.oderId === alice.id).avatarUrl, photo('alice'))
  })

  it('재인증·재개 때 계정의 값이 달라져 있으면(다른 서버에서 바꿈) 연주 중인 방에 알린다', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice', '1.webp'))
    const watcher = await enter(s.url, null, room)
    const alice = await enter(s.url, 'tok:alice', room)
    await perform(alice, [watcher])
    // 이 서버를 거치지 않고 바뀌었다(알림 없음). 캐시(30초)를 피하려고 다른 토큰 문자열로 재인증한다
    s.photos.set('alice', photo('alice', '2.webp'))
    alice.send({ type: 'auth', accessToken: 'tok:alice:refreshed' })
    await settleAll(alice, [watcher])
    assert.deepEqual(photoUpdates(watcher), [{ type: 'participant-updated', oderId: alice.id, avatarUrl: photo('alice', '2.webp') }])

    // 재개: 유예 동안 지워졌다 → welcome·auth-result·room-state 뒤에 participant-updated(null)
    s.photos.set('alice', null)
    alice.ws.terminate()
    await sleep(50)
    const again = await h.client(s.url)
    again.send({ type: 'auth', accessToken: 'tok:alice:again', resumeClientId: alice.id })
    assert.ok(await again.waitFor(m => m.type === 'participant-updated'))
    await settleAll(again, [watcher])
    assert.deepEqual(photoUpdates(watcher).at(-1), { type: 'participant-updated', oderId: alice.id, avatarUrl: null })
    assert.deepEqual(again.inbox.filter(m => m.type !== 'pa-mix-access' && m.type !== 'pa-mix-state').map(m => m.type).slice(0, 5),
      ['welcome', 'welcome', 'auth-result', 'room-state', 'participant-updated'])
  })

  it('방 밖에서 로그인으로 승격한 연결도 검증기의 사진을 받는다', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice'))
    const watcher = await enter(s.url, null, room)
    const c = await h.client(s.url)
    c.send({ type: 'auth' }) // 익명
    c.send({ type: 'auth', accessToken: 'tok:alice' }) // 승격
    c.send({ type: 'join', roomId: room })
    await settle(c)
    await perform(c, [watcher])
    assert.equal(performerUpdate(watcher, c).avatarUrl, photo('alice'))
  })
})

describe('사진 — 바뀜 알림 (participant-updated)', () => {
  it('바꾸기·지우기: 연주 중이면 방 전원에게, 아니면 아무것도 안 간다', async () => {
    const s = await startWs()
    const room = s.room()
    const other = s.room()
    s.photos.set('alice', photo('alice', '1.webp'))
    const anon = await enter(s.url, null, room)
    const viewer = await enter(s.url, 'tok:viewer', room)
    const outsider = await enter(s.url, 'tok:outsider', other)
    const alice = await enter(s.url, 'tok:alice', room)
    const everyone = [anon, viewer, outsider, alice]
    const settleRoom = async () => { for (const c of everyone) await settle(c) }

    // 연주하지 않는 동안 바꿨다 → 아무에게도 안 간다
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '2.webp'))
    await settleRoom()
    for (const c of everyone) assert.deepEqual(photoUpdates(c), [])
    assert.ok(!JSON.stringify(anon.inbox).includes('/avatars/alice/'))

    // 연주를 시작하면 바뀐 값이 간다(검증기의 옛 값이 아니다)
    await perform(alice, everyone)
    assert.equal(performerUpdate(anon, alice).avatarUrl, photo('alice', '2.webp'))

    // 연주 중에 바꿨다 → 방 전원(본인 포함), 다른 방은 아님
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '3.webp'))
    await settleRoom()
    const changed = { type: 'participant-updated', oderId: alice.id, avatarUrl: photo('alice', '3.webp') }
    for (const c of [anon, viewer, alice]) assert.deepEqual(photoUpdates(c), [changed])
    assert.deepEqual(photoUpdates(outsider), [])

    // 같은 값을 다시 알려도 보내지 않는다
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '3.webp'))
    // 다른 사람의 변경(연주 중 아님)·모르는 사용자
    wsProfilePhotoChanged(s.wss, 'viewer', photo('viewer'))
    wsProfilePhotoChanged(s.wss, 'nobody', photo('nobody'))
    await settleRoom()
    for (const c of [anon, viewer, alice]) assert.equal(photoUpdates(c).length, 1)

    // 지우기 → null
    wsProfilePhotoChanged(s.wss, 'alice', null)
    await settleRoom()
    for (const c of [anon, viewer, alice]) assert.deepEqual(photoUpdates(c).at(-1), { type: 'participant-updated', oderId: alice.id, avatarUrl: null })
    const late = await enter(s.url, null, room)
    assert.ok(!('avatarUrl' in participant(late, alice)))

    // 모양이 틀린 주소로 바뀌었다고 알리면 사진 없음으로 다룬다(이미 없으니 다시 알리지 않는다)
    wsProfilePhotoChanged(s.wss, 'alice', photo('viewer', 'stolen.webp'))
    wsProfilePhotoChanged(s.wss, 'alice', '/api/storage/avatars/alice/relative.webp')
    await settleRoom()
    assert.equal(photoUpdates(anon).length, 2)
    assert.ok(!JSON.stringify(anon.inbox).includes('stolen.webp'))
  })

  it('검증 캐시의 옛 값이 되살아나지 않는다: 같은 토큰으로 다시 인증해도 바뀐 값', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice', 'old.webp'))
    const watcher = await enter(s.url, null, room)
    // 첫 연결이 토큰 검증 결과(옛 주소)를 캐시에 넣는다
    const first = await enter(s.url, 'tok:alice', room)
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', 'new.webp'))
    // 검증기(가짜 계정 DB)는 일부러 옛 값 그대로 둔다 — 캐시·토큰에 박힌 값이 옛 것인 경우
    first.send({ type: 'leave' })
    await settle(first)
    const second = await enter(s.url, 'tok:alice', room) // 같은 토큰 → 캐시 적중
    await perform(second, [watcher])
    assert.equal(performerUpdate(watcher, second).avatarUrl, photo('alice', 'new.webp'))
    assert.ok(!JSON.stringify(watcher.inbox).includes('old.webp'))

    // 지운 뒤에도 캐시의 옛 주소가 돌아오지 않는다
    wsProfilePhotoChanged(s.wss, 'alice', null)
    second.send({ type: 'auth', accessToken: 'tok:alice' })
    await settleAll(second, [watcher])
    const late = await enter(s.url, null, room)
    assert.ok(!('avatarUrl' in participant(late, second)))
  })

  it('사진 변경 전에 시작된 진행 중 조회가 변경 뒤에 끝나도 옛 값을 넣지 않는다', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice', 'old.webp'))
    const watcher = await enter(s.url, null, room)
    const c = await h.client(s.url)
    c.send({ type: 'auth', accessToken: 'slow:alice' }) // 검증이 옛 값을 읽고 멈춰 있다
    for (let i = 0; i < 200 && s.gates.length === 0; i++) await sleep(5)
    assert.equal(s.gates.length, 1, '검증이 진행 중')
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', 'new.webp')) // 그 사이 사진이 바뀌었다
    s.photos.set('alice', photo('alice', 'new.webp'))
    s.gates[0]() // 옛 값을 든 조회가 이제 끝난다
    c.send({ type: 'join', roomId: room })
    await settle(c)
    await perform(c, [watcher])
    assert.equal(performerUpdate(watcher, c).avatarUrl, photo('alice', 'new.webp'))
    assert.ok(!JSON.stringify(watcher.inbox).includes('old.webp'))
  })

  it('연주를 멈춘 뒤·내려진 뒤 사진을 바꾸면 아무것도 안 가고, 다시 시작할 때 바뀐 값이 간다', async () => {
    const s = await startWs()
    const room = s.room()
    for (const u of ['alice', 'host']) s.photos.set(u, photo(u, '1.webp'))
    const anon = await enter(s.url, null, room)
    const host = await enter(s.url, 'tok:host', room)
    const alice = await enter(s.url, 'tok:alice', room)
    const all = [anon, host, alice]
    const settleRoom = async () => { for (const c of all) await settle(c) }
    await perform(alice, all)
    assert.equal(performerUpdate(anon, alice).avatarUrl, photo('alice', '1.webp'))

    // 스스로 멈춘 뒤
    alice.send({ type: 'stop-performing' })
    await settleAll(alice, all)
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '2.webp'))
    wsProfilePhotoChanged(s.wss, 'alice', null)
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '3.webp'))
    await settleRoom()
    for (const c of all) assert.deepEqual(photoUpdates(c), [], '멈춘 사람의 변경은 아무에게도 안 간다')
    assert.ok(!JSON.stringify(anon.inbox).includes('2.webp') && !JSON.stringify(anon.inbox).includes('3.webp'))
    const late = await enter(s.url, null, room)
    assert.ok(!('avatarUrl' in participant(late, alice)))

    // 다시 시작하면 그때의 값
    await perform(alice, all)
    assert.equal(performerUpdate(anon, alice).avatarUrl, photo('alice', '3.webp'))

    // 방장이 내린 뒤
    host.send({ type: 'demote-performer', targetId: alice.id })
    await settleAll(host, all)
    assert.equal(performerUpdate(anon, alice).isPerforming, false)
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '4.webp'))
    await settleRoom()
    for (const c of all) assert.deepEqual(photoUpdates(c), [])
    assert.ok(!JSON.stringify(anon.inbox).includes('4.webp'))
  })

  it('유예(끊김) 중에 바뀌면 방에는 한 번만 가고, 재개 때 다시 알리지 않는다', async () => {
    const s = await startWs()
    const room = s.room()
    s.photos.set('alice', photo('alice', '1.webp'))
    const watcher = await enter(s.url, null, room)
    const alice = await enter(s.url, 'tok:alice', room)
    await perform(alice, [watcher])

    // 소켓이 끊겨 유예에 들어간다(방·연주 상태는 유지 — participant-left 없음)
    alice.ws.terminate()
    await sleep(80)
    await settle(watcher)
    assert.ok(!watcher.has(m => m.type === 'participant-left'))

    // 유예 중에 사진이 바뀌었다: 연주 중이므로 방에 알린다
    wsProfilePhotoChanged(s.wss, 'alice', photo('alice', '2.webp'))
    await settle(watcher)
    const changed = { type: 'participant-updated', oderId: alice.id, avatarUrl: photo('alice', '2.webp') }
    assert.deepEqual(photoUpdates(watcher), [changed])
    const during = await enter(s.url, null, room)
    assert.equal(participant(during, alice).avatarUrl, photo('alice', '2.webp'), '유예 중인 연주자의 room-state도 바뀐 값')

    // 재개: 검증기는 일부러 옛 값(1.webp)을 준다 — 기록이 이겨 값이 그대로라 아무것도 다시 보내지 않는다
    const again = await h.client(s.url)
    again.send({ type: 'auth', accessToken: 'tok:alice', resumeClientId: alice.id })
    assert.ok(await again.waitFor(m => m.type === 'welcome' && m.resumed === true))
    await settleAll(again, [watcher, during])
    assert.deepEqual(photoUpdates(watcher), [changed], '재개로 중복되지 않는다')
    assert.deepEqual(photoUpdates(during), [])
    assert.deepEqual(photoUpdates(again), [], '재개한 연결에도 가지 않는다(내 사진은 내 로그인 정보에서 읽는다)')

    // 유예 중에 지웠다가 재개한 경우도 같다
    again.ws.terminate()
    await sleep(80)
    wsProfilePhotoChanged(s.wss, 'alice', null)
    await settle(watcher)
    const third = await h.client(s.url)
    third.send({ type: 'auth', accessToken: 'tok:alice', resumeClientId: alice.id })
    assert.ok(await third.waitFor(m => m.type === 'welcome' && m.resumed === true))
    await settleAll(third, [watcher])
    assert.deepEqual(photoUpdates(watcher), [changed, { type: 'participant-updated', oderId: alice.id, avatarUrl: null }])
    assert.deepEqual(photoUpdates(third), [])
  })

  it('허용 base(avatarUrlBases)를 넘긴 서버는 다른 호스트의 주소를 싣지 않는다', async () => {
    const s = await h.startWsServer({
      avatarUrlBases: ['https://cdn.test/avatars/'],
      limits: { msgBurst: 1000, msgPerSec: 1000, joinBurst: 1000, joinPerSec: 1000 },
      deps: {
        verifyToken: async (token) => verified(token.slice(4), token === 'tok:good' ? photo('good') : `https://evil.example/avatars/${token.slice(4)}/a.webp`),
        fetchRoomMeta: async (roomId) => (roomId === PROBE_ROOM ? null : { hostId: 'host', freeJoin: true }),
      },
    })
    const watcher = await enter(s.url, null, 'hosts')
    const good = await enter(s.url, 'tok:good', 'hosts')
    const bad = await enter(s.url, 'tok:bad', 'hosts')
    await perform(good, [watcher, bad])
    await perform(bad, [watcher, good])
    assert.equal(performerUpdate(watcher, good).avatarUrl, photo('good'))
    assert.ok(!('avatarUrl' in performerUpdate(watcher, bad)))
    wsProfilePhotoChanged(s.wss, 'good', 'https://evil.example/avatars/good/b.webp')
    await settleAll(good, [watcher])
    assert.deepEqual(photoUpdates(watcher), [{ type: 'participant-updated', oderId: good.id, avatarUrl: null }], '다른 호스트로 바뀌면 사진 없음')
    assert.ok(!JSON.stringify(watcher.inbox).includes('evil.example'))
  })

  it('마지막 사진 기록은 토큰 수명(1시간) 뒤에 지워지고, 틀린 주소 경고는 사용자별 1분에 한 번', () => {
    let t = 1_000_000
    const warnings: string[] = []
    const client = { id: 'c1', conn: { ws: { readyState: 0, OPEN: 1 } }, auth: { state: 'authenticated', userId: 'alice' }, member: {}, perform: { isPerforming: false } } as unknown as Client
    const photos = createProfilePhotos({ allClients: () => [client][Symbol.iterator]() as IterableIterator<Client>, roomMembers: () => [] }, { now: () => t, warn: m => warnings.push(m) })

    photos.onChanged('alice', photo('alice', 'set.webp'))
    assert.equal(client.member.avatarUrl, photo('alice', 'set.webp'))
    photos.apply(client, photo('alice', 'stale.webp'))
    assert.equal(client.member.avatarUrl, photo('alice', 'set.webp'), '기록이 이긴다')
    t += PHOTO_RECORD_TTL_MS - 1
    photos.sweep(t)
    photos.apply(client, photo('alice', 'stale.webp'))
    assert.equal(client.member.avatarUrl, photo('alice', 'set.webp'), '수명 안')
    t += 1
    photos.apply(client, photo('alice', 'fresh.webp'))
    assert.equal(client.member.avatarUrl, photo('alice', 'fresh.webp'), '수명이 지나면 검증기 값(그 토큰은 새 값을 담고 있다)')
    photos.sweep(t)

    // 지운 기록(null)도 기록이다
    photos.onChanged('alice', null)
    photos.apply(client, photo('alice', 'stale.webp'))
    assert.equal(client.member.avatarUrl, undefined)

    // 경고: 사용자별 1분에 한 번
    t += PHOTO_RECORD_TTL_MS
    assert.deepEqual(warnings, [])
    photos.apply(client, '/api/storage/avatars/alice/relative.webp')
    photos.apply(client, 'http://cdn.test/avatars/alice/a.webp')
    assert.equal(client.member.avatarUrl, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /rejected/)
    assert.ok(!warnings[0].includes('relative.webp'), '주소 원문은 로그에 남기지 않는다')
    t += 60_000
    photos.apply(client, 'javascript:alert(1)')
    assert.equal(warnings.length, 2)

    // 인증되지 않은 연결에는 넣지 않는다
    const anon = { id: 'c2', conn: client.conn, auth: { state: 'anonymous' }, member: {}, perform: { isPerforming: false } } as unknown as Client
    photos.apply(anon, photo('alice'))
    assert.equal(anon.member.avatarUrl, undefined)
  })
})

describe('사진 라우트 → 시그널링 (같은 서버)', () => {
  const UID = '11111111-2222-3333-4444-555555555555'
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(512, 7)])

  async function startBoth(publicBase: string | null) {
    const mem = memoryStorage('avatars', { publicBase })
    const writes: (string | null)[] = []
    let wssRef: import('ws').WebSocketServer | null = null
    const verifyToken = async (token: string) => (token.startsWith('tok:') ? verified(token.slice(4)) : null)
    const app = createApp({
      supabase: null, verifyToken, avatarStorage: mem.adapter, imageStorage: null, rateLimits: false,
      profilePhotoMetadata: { async set(_u, url) { writes.push(url) } },
      onProfilePhotoChanged: (userId, url) => { if (wssRef) wsProfilePhotoChanged(wssRef, userId, url) },
    })
    const s = await h.startWsServer({
      limits: { msgBurst: 1000, msgPerSec: 1000, joinBurst: 1000, joinPerSec: 1000 },
      deps: { verifyToken, fetchRoomMeta: async (roomId) => (roomId === PROBE_ROOM ? null : { hostId: 'host', freeJoin: true }) },
    }, app)
    wssRef = s.wss
    const http = s.url.replace('ws://', 'http://')
    const call = (path: string, body: unknown, method = 'POST') =>
      fetch(`${http}/api/storage/avatars${path}`, { method, headers: { 'Content-Type': 'application/json', ...bearer(UID) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const upload = async () => {
      await sleep(3)
      const { key } = await (await call('/upload-url', { contentType: 'image/png', size: PNG.length })).json() as { key: string }
      await mem.adapter.put(`pending/${key}`, PNG, { contentType: 'image/png' })
      return key
    }
    return { ...s, mem, writes, call, upload }
  }

  it('올리기 확인·지우기가 성공하면 연주 중인 방에 participant-updated가 간다', async () => {
    const s = await startBoth('https://cdn.test')
    const anon = await enter(s.url, null, 'r')
    const me = await enter(s.url, `tok:${UID}`, 'r')
    await perform(me, [anon])
    assert.ok(!('avatarUrl' in performerUpdate(anon, me)), '처음에는 사진이 없다')

    const key = await s.upload()
    // 본문에 남의 userId·주소를 실어도 쓰지 않는다
    const done = await s.call('/complete', { key, userId: 'someone-else', url: 'https://evil.test/avatars/x/y.png', avatarUrl: 'https://evil.test/a.png' })
    assert.equal(done.status, 200)
    const url = avatarViewUrl(s.mem.adapter, key)
    assert.equal(url, `https://cdn.test/avatars/${key}`)
    await settleAll(me, [anon])
    assert.deepEqual(photoUpdates(anon), [{ type: 'participant-updated', oderId: me.id, avatarUrl: url }])
    assert.deepEqual(photoUpdates(me), photoUpdates(anon))

    // 실패한 확인(없는 key)은 알리지 않는다
    assert.notEqual((await s.call('/complete', { key: `${UID}/1700000000000-00000000-0000-4000-8000-000000000000.png` })).status, 200)
    await settleAll(me, [anon])
    assert.equal(photoUpdates(anon).length, 1)

    assert.equal((await s.call('', undefined, 'DELETE')).status, 200)
    await settleAll(me, [anon])
    assert.deepEqual(photoUpdates(anon).at(-1), { type: 'participant-updated', oderId: me.id, avatarUrl: null })
    assert.deepEqual(s.writes, [url, null])
  })

  it('PUBLIC_API_URL 없는 서버의 상대 경로는 방에 실리지 않는다(기록은 그대로)', async () => {
    const saved = process.env.PUBLIC_API_URL
    delete process.env.PUBLIC_API_URL
    try {
      const s = await startBoth(null)
      const anon = await enter(s.url, null, 'r2')
      const me = await enter(s.url, `tok:${UID}`, 'r2')
      await perform(me, [anon])
      const key = await s.upload()
      assert.equal((await s.call('/complete', { key })).status, 200)
      await settleAll(me, [anon])
      assert.equal(s.writes[0], `/api/storage/avatars/${key}`, '기록은 상대 경로')
      assert.deepEqual(photoUpdates(anon), [], '사진 없음 → 없음: 알릴 것이 없다')
      assert.ok(!JSON.stringify(anon.inbox).includes('avatarUrl'))
    } finally {
      if (saved !== undefined) process.env.PUBLIC_API_URL = saved
    }
  })

  it('알림 순서 = 기록 순서(리뷰 Low-3): 겹친 올리기 확인과 지우기, 정리가 늦게 끝나도 마지막 알림은 마지막으로 쓴 값', async () => {
    const mem = memoryStorage('avatars', { publicBase: 'https://cdn.test' })
    const events: string[] = []
    const name = (url: string | null) => (url === null ? 'null' : 'K')
    // 저장소 정리(list)를 붙잡는다: complete의 두 번째 list(= 기록 뒤 정리)부터 멈춘다
    let lists = 0
    let holdCleanup = false
    const cleanupGate: (() => void)[] = []
    const storage: StorageAdapter = {
      ...mem.adapter,
      async list(prefix) {
        const n = ++lists
        if (holdCleanup && n >= 2) await new Promise<void>(r => cleanupGate.push(r))
        return mem.adapter.list(prefix)
      },
    }
    // 기록 쓰기도 붙잡을 수 있다(GoTrue 왕복)
    const writeGate: (() => void)[] = []
    let holdWrites = false
    const meta: ProfilePhotoMetadata = {
      async set(_userId, url) {
        events.push(`write-start:${name(url)}`)
        if (holdWrites) await new Promise<void>(r => writeGate.push(r))
        events.push(`write-done:${name(url)}`)
      },
    }
    const http = await h.listenHttp(createApp({
      supabase: null, verifyToken: async (t: string) => verified(t.slice(4)), avatarStorage: storage, imageStorage: null, rateLimits: false,
      profilePhotoMetadata: meta,
      onProfilePhotoChanged: (userId, url) => { assert.equal(userId, UID); events.push(`notify:${name(url)}`) },
    }))
    const call = (path: string, body: unknown, method = 'POST') =>
      fetch(`${http}/api/storage/avatars${path}`, { method, headers: { 'Content-Type': 'application/json', ...bearer(UID) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const upload = async () => {
      await sleep(3)
      const { key } = await (await call('/upload-url', { contentType: 'image/png', size: PNG.length })).json() as { key: string }
      await mem.adapter.put(`pending/${key}`, PNG, { contentType: 'image/png' })
      return key
    }
    const until = async (pred: () => boolean) => { for (let i = 0; i < 400 && !pred(); i++) await sleep(5); assert.ok(pred(), events.join(' ')) }

    // (가) 리뷰의 순서: complete가 기록을 쓰고 정리에서 멈춘 사이 DELETE가 끝난다 → 알림은 K, null 순(마지막 = 마지막으로 쓴 null)
    holdCleanup = true
    const complete = call('/complete', { key: await upload() })
    await until(() => cleanupGate.length === 1)
    assert.deepEqual(events, ['write-start:K', 'write-done:K', 'notify:K'], '정리 전에, 방금 쓴 값으로 알린다')
    holdCleanup = false
    assert.equal((await call('', undefined, 'DELETE')).status, 200)
    cleanupGate[0]() // complete의 정리가 이제야 끝난다
    assert.equal((await complete).status, 200)
    assert.deepEqual(events, ['write-start:K', 'write-done:K', 'notify:K', 'write-start:null', 'write-done:null', 'notify:null'])

    // (나) 기록 쓰기 자체가 겹친다: 먼저 시작한 쓰기가 끝나기 전에는 다음 쓰기를 시작하지 않는다(사용자별 한 줄)
    events.length = 0
    holdWrites = true
    const slow = call('/complete', { key: await upload() })
    await until(() => writeGate.length === 1)
    const del = call('', undefined, 'DELETE')
    await sleep(60)
    assert.deepEqual(events, ['write-start:K'], '지우기의 쓰기는 줄을 선다')
    holdWrites = false
    writeGate[0]()
    assert.deepEqual([(await slow).status, (await del).status], [200, 200])
    assert.deepEqual(events, ['write-start:K', 'write-done:K', 'notify:K', 'write-start:null', 'write-done:null', 'notify:null'])

    // (다) 쓰기가 던지면 알리지 않고 500, 그 뒤의 쓰기는 막히지 않는다
    events.length = 0
    const failing = await h.listenHttp(createApp({
      supabase: null, verifyToken: async (t: string) => verified(t.slice(4)), avatarStorage: mem.adapter, imageStorage: null, rateLimits: false,
      profilePhotoMetadata: { async set(_u, url) { if (url === null && !events.includes('failed')) { events.push('failed'); throw new Error('gotrue down') } events.push(`write:${name(url)}`) } },
      onProfilePhotoChanged: (_u, url) => { events.push(`notify:${name(url)}`) },
    }))
    const del2 = () => fetch(`${failing}/api/storage/avatars`, { method: 'DELETE', headers: bearer(UID) })
    assert.equal((await del2()).status, 500)
    assert.equal((await del2()).status, 200)
    assert.deepEqual(events, ['failed', 'write:null', 'notify:null'])
  })

  it('알림이 던져도 응답은 성공이고, 알림 콜백이 없어도 동작한다', async () => {
    const mem = memoryStorage('avatars', { publicBase: 'https://cdn.test' })
    const calls: [string, string | null][] = []
    const app = (throwing: boolean, withCallback = true) => createApp({
      supabase: null, verifyToken: async (t: string) => verified(t.slice(4)), avatarStorage: mem.adapter, imageStorage: null, rateLimits: false,
      profilePhotoMetadata: { async set() {} },
      onProfilePhotoChanged: withCallback ? (userId, url) => { calls.push([userId, url]); if (throwing) throw new Error('boom') } : undefined,
    })
    for (const [throwing, withCallback] of [[true, true], [false, false]] as const) {
      const http = await h.listenHttp(app(throwing, withCallback))
      const r = await fetch(`${http}/api/storage/avatars`, { method: 'DELETE', headers: bearer(UID) })
      assert.equal(r.status, 200)
    }
    assert.deepEqual(calls, [[UID, null]])
  })
})
