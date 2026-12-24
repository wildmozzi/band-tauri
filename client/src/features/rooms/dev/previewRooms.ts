import type { MyRoom, Room } from '../roomModel'

const room = (fields: Partial<Room> & Pick<Room, 'id' | 'title' | 'genre'>): Room => ({
  vibe: '함께 음악을 만들어요',
  musicians: 1,
  capacity: 6,
  status: 'open',
  tags: [],
  instrumentSlots: [],
  freeJoin: true,
  hasPassword: false,
  ...fields,
})

/**
 * 합주실 목록 미리보기(/dev/shell?screen=rooms)의 가짜 방 — 개발 서버와 e2e 빌드에서만 받는다.
 * 상태 셋(입장 가능·녹음 중·잠김), 비밀번호, 긴 이름, 숨는 태그, 악기 자리(찬 자리/정원, 연주 중인 수를 모를 때의 정원만)가 한 번씩 나온다.
 */
export const PREVIEW_ROOMS: Room[] = [
  room({
    id: 'preview-1',
    title: '금요일 밤 블루스 잼',
    vibe: '매주 금요일 10시, 셔플 위주로 편하게 연주해요. 처음 오신 분도 환영해요.',
    genre: '블루스',
    musicians: 3,
    tags: ['즉흥연주', '초보환영'],
    instrumentSlots: [
      { instrument: 'guitar', count: 2 },
      { instrument: 'bass', count: 1 },
      { instrument: 'drums', count: 1 },
    ],
    instrumentFilled: { guitar: 1, drums: 1 },
    freeJoin: false,
  }),
  room({
    id: 'preview-2',
    title: '재즈 스탠더드 연습 — Autumn Leaves',
    vibe: '리얼북 1권에서 한 곡씩 골라 맞춰 봅니다.',
    genre: '재즈',
    musicians: 4,
    capacity: 8,
    status: 'recording',
    tags: ['경력자', '정기모임', '녹음가능', '세션구함', '커버곡'],
    instrumentSlots: [
      { instrument: 'keyboard', count: 1 },
      { instrument: 'bass', count: 1 },
    ],
    instrumentFilled: { keyboard: 1 },
    freeJoin: false,
    hasPassword: true,
  }),
  room({ id: 'preview-3', title: '록 커버 밴드 정기 합주', genre: '록', musicians: 5, status: 'locked', tags: ['커버곡', '정기모임'], freeJoin: false }),
  room({
    id: 'preview-4',
    title: '퇴근 후 펑크 그루브',
    vibe: '베이스 구합니다. 템포 100 안팎으로 가볍게.',
    genre: '펑크',
    musicians: 2,
    capacity: 4,
    tags: ['세션구함'],
    instrumentSlots: [{ instrument: 'bass', count: 1 }],
    instrumentFilled: {},
  }),
  room({
    id: 'preview-5',
    title: '띄어쓰기없이아주길게지은합주실이름이어도줄밖으로넘치지않아야합니다',
    genre: '팝',
    capacity: 20,
    instrumentSlots: [
      { instrument: 'vocal', count: 2 },
      { instrument: 'other', count: 1 },
    ],
  }),
  room({ id: 'preview-6', title: '클래식 실내악 리허설', vibe: '현악 사중주 악보를 미리 받아 오세요.', genre: '클래식', musicians: 3, capacity: 4, tags: ['경력자'], freeJoin: false, hasPassword: true }),
]

const myRoom = (fields: Partial<MyRoom> & Pick<MyRoom, 'id' | 'title'>): MyRoom => ({
  description: null,
  host_id: 'preview-host',
  max_participants: 6,
  current_participants: 0,
  status: 'open',
  genre: null,
  tags: [],
  created_at: '2026-11-02T10:00:00.000Z',
  free_join: true,
  instrument_slots: [],
  is_private: false,
  has_password: false,
  ...fields,
})

/** 내 합주실 미리보기의 가짜 방: 상태 셋, 비공개·비밀번호, 긴 이름·소개, 숨는 태그, 악기 자리. 첫 방을 방 설정 미리보기에도 쓴다 */
export const PREVIEW_MY_ROOMS: MyRoom[] = [
  myRoom({
    id: 'preview-mine-1',
    title: '금요일 밤 블루스 잼',
    description: '매주 금요일 10시, 셔플 위주로 편하게 연주해요. 처음 오신 분도 환영해요. 앰프 모델링은 각자 준비하고, 박자는 공유 메트로놈에 맞춰요.',
    genre: '블루스',
    max_participants: 8,
    current_participants: 3,
    tags: ['즉흥연주', '초보환영', '정기모임', '금요일', '녹음가능'],
    free_join: false,
    instrument_slots: [
      { instrument: 'guitar', count: 2 },
      { instrument: 'bass', count: 1 },
      { instrument: 'drums', count: 1 },
    ],
  }),
  myRoom({ id: 'preview-mine-2', title: '비밀 연습실', status: 'locked', genre: '팝', is_private: true, has_password: true }),
  myRoom({
    id: 'preview-mine-3',
    title: '띄어쓰기없이아주길게지은합주실이름이어도줄밖으로넘치지않아야합니다',
    status: 'recording',
    genre: '재즈',
    max_participants: 20,
    current_participants: 12,
    tags: ['커버곡'],
    has_password: true,
    instrument_slots: [{ instrument: 'keyboard', count: 1 }],
  }),
]
