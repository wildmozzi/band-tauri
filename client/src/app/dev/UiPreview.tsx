import { useRef, useState, type ReactNode } from 'react'
import {
  Avatar,
  Checkbox,
  Dialog,
  FormField,
  FormGroup,
  Icon,
  ICON_NAMES,
  IconButton,
  KeyLed,
  Knob,
  LevelRing,
  Meter,
  Notice,
  NumberField,
  Panel,
  Popover,
  RuleLabel,
  ScrollRow,
  Select,
  Slider,
  StatusDot,
  Switch,
  TabPanel,
  Tabs,
  Tag,
  TextArea,
  TextInput,
  UiButton,
  paintLevelRing,
  uiButtonClass,
  uiText,
  type MeterHandle,
} from '../../shared/ui/kit'
import { cx } from '../../shared/ui/cx'
import styles from './UiPreview.module.css'

type Theme = 'dark' | 'light'
type Monitor = 'monitor' | 'pa'

const PHOTO =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#7a8"/><circle cx="20" cy="16" r="7" fill="#fff"/><path d="M6 40a14 14 0 0 1 28 0" fill="#fff"/></svg>',
  )
const VARIANTS = ['primary', 'secondary', 'ghost', 'accent', 'danger'] as const
const SIZES = ['md', 'sm', 'xs'] as const
const FORMATS = [
  { value: 'wav24', label: 'WAV 24비트' },
  { value: 'flac', label: 'FLAC' },
] as const
const SWATCHES = [
  'bg', 'panel', 'raised', 'line', 'edge', 'edge-strong', 'text', 'text-sub', 'text-faint', 'primary', 'primary-ink', 'accent', 'accent-ink',
  'sel-bg', 'sel-ink', 'ok', 'warn', 'bad', 'bad-ink', 'track', 'cap', 'cap-edge', 'hover', 'active',
]
const RING_LEVELS = [0, 0.1, 0.8]
const panText = (pan: number) => (pan === 0 ? '가운데' : `${pan < 0 ? '왼쪽' : '오른쪽'} ${Math.round(Math.abs(pan) * 100)}`)
const GENRES = ['전체', '록', '재즈', '블루스', '클래식', '팝', '힙합', '일렉트로닉', '포크']
const STRIPS = [
  { name: '도윤', db: '0 dB', value: 0.78, level: 0.64 },
  { name: '서연', db: '−3 dB', value: 0.68, level: 0.48 },
  { name: '민재', db: '−8 dB', value: 0.54, level: 0.72 },
]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel as="section" className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      {children}
    </Panel>
  )
}

/** 개발·검수용 부품 미리보기 (/dev/ui — 개발 서버와 e2e 빌드에만 있다). 테마는 안쪽 컨테이너에 직접 건다 */
export function UiPreview() {
  const [theme, setTheme] = useState<Theme>('dark')
  const [muted, setMuted] = useState(true)
  const [genre, setGenre] = useState('재즈')
  const [freeJoin, setFreeJoin] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [note, setNote] = useState('매주 금요일 10시, 셔플 위주로 편하게 연주해요.')
  const [monitor, setMonitor] = useState<Monitor>('monitor')
  const [volume, setVolume] = useState(0.7)
  const [click, setClick] = useState(0.8)
  const [faders, setFaders] = useState(STRIPS.map((s) => s.value))
  const [bars, setBars] = useState(1)
  const [countIn, setCountIn] = useState(true)
  const [clickInRec, setClickInRec] = useState(false)
  const [requestOpen, setRequestOpen] = useState(false)
  const [edgeOpen, setEdgeOpen] = useState(false)
  const [aboveOpen, setAboveOpen] = useState(false)
  const [format, setFormat] = useState<(typeof FORMATS)[number]['value']>('wav24')
  const [busy, setBusy] = useState(false)
  const [removed, setRemoved] = useState(false)
  const [pan, setPan] = useState(-0.3)
  const [ledOn, setLedOn] = useState(false)
  const meterRef = useRef<MeterHandle>(null)

  return (
    <div className={cx(uiText, styles.preview)} data-theme={theme} data-testid="ui-preview">
      <header className={styles.head}>
        <h1 className={styles.title}>UI 부품 미리보기</h1>
        <Tabs
          idBase="preview-theme"
          label="미리보기 테마"
          items={[
            { id: 'dark', label: '다크' },
            { id: 'light', label: '라이트' },
          ]}
          value={theme}
          onChange={setTheme}
        />
      </header>

      <TabPanel idBase="preview-theme" tab={theme} className={styles.grid}>
        <Section title="색">
          <ul className={styles.swatches}>
            {SWATCHES.map((s) => (
              <li key={s} className={styles.item}>
                <span className={styles.chip} style={{ background: `var(--ui-${s})` }} />
                {s}
              </li>
            ))}
          </ul>
          <p className={styles.text}>본문 글자 가나다 ABC 0123456789</p>
          <p className={cx(styles.text, styles.sub)}>보조 글자, 연주자 5/6, 관람 12명</p>
          <p className={cx(styles.text, styles.faint)}>흐린 글자, 메시지 입력</p>
        </Section>

        <Section title="버튼">
          {SIZES.map((size) => (
            <div key={size} className={styles.row}>
              {VARIANTS.map((v) => (
                <UiButton key={v} variant={v} size={size}>
                  {v} {size}
                </UiButton>
              ))}
            </div>
          ))}
          <div className={styles.row}>
            {VARIANTS.map((v) => (
              <UiButton key={v} variant={v} disabled>
                {v} 꺼짐
              </UiButton>
            ))}
          </div>
          <div className={styles.row}>
            <UiButton variant="primary" icon={<Icon name="metronome" />}>
              메트로놈 시작
            </UiButton>
            <UiButton icon={<StatusDot status="bad" label="녹음 전" />}>녹음 시작</UiButton>
            <UiButton size="sm" pressed={muted} onClick={() => setMuted(!muted)} icon={<Icon name={muted ? 'mute' : 'volume'} />}>
              음소거
            </UiButton>
            <UiButton size="sm" pressed={!muted} onClick={() => setMuted(!muted)}>
              모니터링
            </UiButton>
          </div>
          <div className={styles.row}>
            <a href="/dev/ui" className={uiButtonClass({ variant: 'primary' })}>
              버튼 모양 링크
            </a>
            <a href="/dev/ui" className={uiButtonClass({ size: 'sm' })}>
              링크 sm
            </a>
          </div>
          <div className={styles.row}>
            <IconButton icon="settings" aria-label="오디오 설정" />
            <IconButton icon="leave" aria-label="나가기" variant="secondary" />
            <IconButton icon="send" aria-label="보내기" variant="primary" />
            <IconButton icon="close" aria-label="닫기" size="sm" />
            <IconButton icon="mic" aria-label="마이크" pressed />
            <IconButton icon="more" aria-label="더보기" disabled />
            <IconButton icon="more" aria-label="채널 메뉴" size="xs" />
          </div>
        </Section>

        <Section title="아이콘 16 / 20">
          <ul className={styles.icons}>
            {ICON_NAMES.map((n) => (
              <li key={n} className={styles.item}>
                <Icon name={n} />
                <Icon name={n} size={20} />
                <span>{n}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="옆으로 미는 줄">
          <div className={styles.narrow}>
            <ScrollRow role="group" aria-label="장르" current={genre}>
              {GENRES.map((g) => (
                <UiButton key={g} size="sm" variant="ghost" pressed={genre === g} onClick={() => setGenre(g)}>
                  {g}
                </UiButton>
              ))}
            </ScrollRow>
          </div>
        </Section>

        <Section title="탭">
          <Tabs
            idBase="preview-monitor"
            label="듣는 소리"
            items={[
              { id: 'monitor', label: '내 모니터' },
              { id: 'pa', label: '관객 PA' },
            ]}
            value={monitor}
            onChange={setMonitor}
          />
          <TabPanel idBase="preview-monitor" tab={monitor} focusable>
            <p className={cx(styles.text, styles.sub)}>{monitor === 'monitor' ? '내 귀에만 들리는 소리' : '관람자에게 들리는 소리'}</p>
          </TabPanel>
        </Section>

        <Section title="아바타">
          <div className={styles.row}>
            {(['sm', 'md', 'lg', 'xl'] as const).map((size) => (
              <Avatar key={size} name="도윤" size={size} />
            ))}
            {(['sm', 'md', 'lg', 'xl'] as const).map((size) => (
              <Avatar key={size} name="사진" src={PHOTO} size={size} />
            ))}
            <Avatar name="error" src="data:image/png;base64,AAAA" label="error (사진 실패)" />
            <Avatar name=" " label="이름 없음" />
          </div>
          {/* 소리에 반응하는 사진 고리: 꺼짐·작은 소리·큰 소리(작은 것은 채널 스트립, 큰 것은 웹 연주자 카드) */}
          <div className={styles.row} data-testid="level-rings">
            {RING_LEVELS.map((level) => (
              <LevelRing key={`sm${level}`} litRef={(el) => paintLevelRing(el, level)}>
                <Avatar name="도윤" size="sm" />
              </LevelRing>
            ))}
            {RING_LEVELS.map((level) => (
              <LevelRing key={`lg${level}`} size="lg" litRef={(el) => paintLevelRing(el, level)}>
                <Avatar name="서연" src={PHOTO} />
              </LevelRing>
            ))}
          </div>
        </Section>

        <Section title="손잡이·구획 이름·단추 표시등">
          <RuleLabel>메트로놈</RuleLabel>
          <div className={styles.row}>
            <Knob label="패닝" min={-1} max={1} value={pan} onChange={setPan} valueText={panText(pan)} />
            <span data-testid="knob-value">{panText(pan)}</span>
            <Knob label="왼쪽 끝" min={-1} max={1} value={-1} onChange={() => {}} />
            <Knob label="오른쪽 끝" min={-1} max={1} value={1} onChange={() => {}} />
            <Knob label="꺼진 손잡이" min={-1} max={1} value={0.4} onChange={() => {}} disabled />
          </div>
          <RuleLabel as="h3" tools={<IconButton icon="settings" size="xs" aria-label="녹음 설정" />}>
            녹음
          </RuleLabel>
          <div className={styles.row}>
            <UiButton size="sm" icon={<KeyLed />} pressed={ledOn} onClick={() => setLedOn(!ledOn)}>
              음소거
            </UiButton>
            <UiButton size="sm" icon={<KeyLed />} pressed>
              모니터링
            </UiButton>
            <UiButton icon={<KeyLed tone="rec" lit />}>녹음</UiButton>
            <UiButton icon={<KeyLed />} disabled>
              꺼진 단추
            </UiButton>
          </div>
        </Section>

        <Section title="레벨 막대">
          <Meter label="방송 소리" value={0.62} right={0.55} stereo />
          <div className={styles.row}>
            <div style={{ width: 120, '--ui-meter-size': '8px' } as React.CSSProperties}>
              <Meter ref={meterRef} label="연주자 레벨" value={0.3} />
            </div>
            <UiButton size="sm" onClick={() => meterRef.current?.set(0.9)}>
              ref로 90%
            </UiButton>
          </div>
          <div className={styles.row} style={{ height: 80 }}>
            {[0, 0.25, 0.5, 0.75, 1].map((v) => (
              <Meter key={v} orientation="vertical" value={v} />
            ))}
            <Meter orientation="vertical" value={0.8} right={0.6} stereo />
          </div>
        </Section>

        <Section title="슬라이더">
          <div className={styles.row}>
            <span className={styles.grow}>
              <Slider label="방송 음량" value={volume} onChange={setVolume} valueText={`${Math.round(volume * 100)}%`} />
            </span>
            <span data-testid="volume">
              {Math.round(volume * 100)}%
            </span>
          </div>
          <Slider label="클릭 크기" cap="bar" tone="neutral" value={click} onChange={setClick} />
          <Slider label="꺼진 슬라이더" value={0.4} onChange={() => {}} disabled />
          <div className={styles.strips}>
            {STRIPS.map((s, i) => (
              <div key={s.name} className={styles.strip}>
                <Avatar name={s.name} size="sm" />
                <strong>{s.name}</strong>
                <div className={styles.fader}>
                  <Meter orientation="vertical" value={s.level} />
                  <Slider
                    label={`${s.name} 음량`}
                    orientation="vertical"
                    value={faders[i]}
                    onChange={(v) => setFaders((f) => f.map((x, j) => (j === i ? v : x)))}
                  />
                </div>
                <span>{s.db}</span>
                <UiButton size="sm">음소거</UiButton>
              </div>
            ))}
            <div className={styles.strip}>
              <Avatar name="?" size="sm" />
              <strong>꺼짐</strong>
              <div className={styles.fader}>
                <Meter orientation="vertical" />
                <Slider label="꺼진 페이더" orientation="vertical" value={0.5} onChange={() => {}} disabled />
              </div>
            </div>
          </div>
        </Section>

        <Section title="입력">
          <div className={styles.row}>
            <Checkbox checked={countIn} onChange={setCountIn}>
              카운트인
            </Checkbox>
            <NumberField label="카운트인 마디 수" value={bars} onChange={setBars} min={1} max={8} unit="마디" />
          </div>
          <div className={styles.row}>
            <Checkbox checked={clickInRec} onChange={setClickInRec}>
              녹음 중에도 클릭
            </Checkbox>
            <Checkbox checked onChange={() => {}} disabled>
              켜진 채 꺼짐
            </Checkbox>
            <NumberField label="꺼진 숫자" value={4} onChange={() => {}} min={1} max={8} disabled />
          </div>
          <div className={styles.row}>
            <Select label="녹음 파일 형식" value={format} onChange={setFormat} options={FORMATS} />
            <Select label="박자" size="sm" value="4" onChange={() => {}} options={[{ value: '4', label: '4/4' }]} />
            <Select label="꺼진 선택" size="sm" value="flac" onChange={() => {}} options={FORMATS} disabled />
          </div>
          <TextInput aria-label="채팅" placeholder="메시지 입력" />
          <TextInput aria-label="방 제목" defaultValue="금요일 밤 블루스 잼" />
          <TextInput aria-label="잘못된 값" defaultValue="잘못된 값" invalid />
          <TextInput aria-label="꺼진 입력" defaultValue="꺼진 입력" disabled />
          <TextInput aria-label="날짜" type="date" defaultValue="1999-04-12" />
        </Section>

        <Section title="폼 칸·스위치">
          <FormField label="방 제목 (필수)" hint="100자까지" error="방 제목을 입력하세요.">
            {(control) => <TextInput {...control} placeholder="예: 주말 재즈 세션" />}
          </FormField>
          <FormField label="설명">{(control) => <TextArea {...control} rows={2} placeholder="선택사항" />}</FormField>
          <FormGroup label="참여 방식" hint="묶음의 도움말">
            <Switch checked={freeJoin} onChange={setFreeJoin} description={freeJoin ? '누구나 바로 연주자로 참여할 수 있습니다' : '방장이 승인해야 연주자로 참여할 수 있습니다'}>
              자유 참여
            </Switch>
            <Switch checked={!freeJoin} onChange={(on) => setFreeJoin(!on)}>
              반대로
            </Switch>
            <Switch checked onChange={() => {}} disabled>
              켜진 채 꺼짐
            </Switch>
            <Switch checked={false} onChange={() => {}} disabled>
              꺼진 채 꺼짐
            </Switch>
          </FormGroup>
        </Section>

        <Section title="면·상태 점·꼬리표">
          <div className={styles.row}>
            <Panel padding="sm">panel</Panel>
            <Panel padding="sm" tone="raised">
              raised
            </Panel>
            <Panel padding="sm" tone="bg" shape="square">
              bg square
            </Panel>
          </div>
          <div className={styles.row}>
            <StatusDot status="ok">오디오 정상</StatusDot>
            <StatusDot status="warn">지연 큼</StatusDot>
            <StatusDot status="bad">끊김</StatusDot>
            <StatusDot status="ok" label="연결됨" />
          </div>
          <div className={styles.row}>
            <Tag>초보환영</Tag>
            <Tag>정기모임</Tag>
            <Tag tone="accent">Standard</Tag>
          </div>
        </Section>

        <Section title="안내 줄">
          <Notice>이 방은 방장 승인이 필요합니다</Notice>
          <Notice tone="warn" actions={<UiButton size="sm">허용</UiButton>}>
            서연님이 에코 측정을 요청했습니다
          </Notice>
          <Notice tone="bad" actions={<UiButton size="sm">안내 닫기</UiButton>}>
            관람자로 내리지 못했습니다. 이미 연주를 멈춘 참가자입니다.
          </Notice>
        </Section>

        <Section title="대화상자·여러 줄 입력">
          <TextArea aria-label="방 소개" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          <UiButton onClick={() => setDialogOpen(true)}>대화상자 열기</UiButton>
          {dialogOpen && (
            <Dialog
              title="합주실 설정"
              description="방장만 바꿀 수 있습니다"
              onClose={() => setDialogOpen(false)}
              footer={
                <>
                  <UiButton onClick={() => setDialogOpen(false)}>취소</UiButton>
                  <UiButton variant="primary" onClick={() => setDialogOpen(false)}>
                    저장
                  </UiButton>
                </>
              }
            >
              <TextInput aria-label="방 제목" defaultValue="금요일 밤 블루스 잼" />
            </Dialog>
          )}
        </Section>

        <Section title="팝업">
          {/* 포커스되는 조상(모달 본문 등) 안에서도 여는 버튼으로 닫혀야 한다(Safari) */}
          <div className={styles.popover} data-testid="popover-area" tabIndex={-1}>
            <Popover
              open={requestOpen}
              onOpenChange={setRequestOpen}
              label="참여 요청"
              trigger={(p) => (
                <UiButton {...p}>참여 요청 1</UiButton>
              )}
            >
              <div>
                <strong>지호</strong> <span className={styles.sub}>보컬</span>
              </div>
              <div className={styles.sub}>연주에 참여하고 싶어 해요</div>
              <div className={styles.row}>
                <UiButton variant="primary" onClick={() => setRequestOpen(false)}>
                  받기
                </UiButton>
                <UiButton onClick={() => setRequestOpen(false)}>거절</UiButton>
              </div>
            </Popover>
            {/* 오른쪽 끝 + 기본 정렬: 화면 안으로 밀려야 한다. 안의 버튼은 누르면 꺼지거나 사라진다(포커스가 갈 곳을 잃음) */}
            <Popover
              open={edgeOpen}
              onOpenChange={(next) => {
                setEdgeOpen(next)
                setBusy(false)
                setRemoved(false)
              }}
              label="끝 팝업"
              trigger={(p) => <UiButton {...p}>끝 팝업</UiButton>}
            >
              <div className={styles.sub}>화면 끝을 넘지 않게 안쪽으로 밀립니다</div>
              <div className={styles.row}>
                <UiButton disabled={busy} onClick={() => setBusy(true)}>
                  누르면 꺼짐
                </UiButton>
                {!removed && <UiButton onClick={() => setRemoved(true)}>누르면 사라짐</UiButton>}
              </div>
            </Popover>
            {/* 화면 아래쪽에 있는 버튼: 위로 띄운다 */}
            <Popover open={aboveOpen} onOpenChange={setAboveOpen} label="위 팝업" side="top" trigger={(p) => <UiButton {...p}>위 팝업</UiButton>}>
              <div className={styles.sub}>버튼 위에 뜹니다</div>
            </Popover>
          </div>
        </Section>
      </TabPanel>
    </div>
  )
}
