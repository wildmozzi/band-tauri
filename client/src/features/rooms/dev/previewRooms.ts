import type { Room } from '../roomModel'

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
 * 상태 셋(입장 가능·녹음 중·잠김), 비밀번호, 긴 이름, 숨는 태그, 악기 자리가 한 번씩 나온다.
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
