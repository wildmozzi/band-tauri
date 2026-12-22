/**
 * 디코드하기 전에 파일 머리만 읽어 채널 수를 어림한다(P2-38 C1, #302 리뷰 Medium-2).
 *
 * 웹뷰 `decodeAudioData`는 채널 수만큼 메모리를 쓴다(10분 5.1 AAC 정점 약 2.5 GB, 설계 backing-track-design.md C1 측정). 엔진 쪽
 * 스트리밍 변환(C1b)이 들어오기 전까지의 임시 장치다. 읽는 형식: WAV(fmt), FLAC(STREAMINFO), Ogg(Opus·Vorbis 머리), MP4/M4A(stsd의
 * 오디오 항목). mp3는 2채널을 넘지 않는다. 모르는 형식·깨진 머리는 null(막지 않는다 — 디코드한 뒤 채널 검사가 그대로 있다).
 */

/** moov를 통째로 읽는 상한(보통 수백 kB) */
const MAX_MOOV_BYTES = 8 * 1024 * 1024
/** 맨 위 상자를 따라가는 횟수 상한 */
const MAX_TOP_BOXES = 64
const MP4_AUDIO = new Set(['mp4a', 'ac-3', 'ec-3', 'alac', 'Opus', 'fLaC'])
/** 따라 내려가는 MP4 상자 */
const MP4_PATH = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])

const bytesOf = async (file: Blob, start: number, end: number) => new DataView(await file.slice(start, end).arrayBuffer())
const tag = (v: DataView, at: number) => (at + 4 <= v.byteLength ? String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3)) : '')

/** 채널 수. 모르면 null */
export async function probeChannels(file: Blob): Promise<number | null> {
  try {
    const head = await bytesOf(file, 0, 4096)
    const magic = tag(head, 0)
    if (magic === 'RIFF' && tag(head, 8) === 'WAVE') return wavChannels(head)
    if (magic === 'fLaC' && head.byteLength >= 21) return ((head.getUint8(20) >> 1) & 7) + 1
    if (magic === 'OggS') return oggChannels(head)
    if (tag(head, 4) === 'ftyp') return await mp4Channels(file)
    return null
  } catch {
    return null
  }
}

function wavChannels(v: DataView): number | null {
  for (let at = 12; at + 10 <= v.byteLength; ) {
    const size = v.getUint32(at + 4, true)
    if (tag(v, at) === 'fmt ') return v.getUint16(at + 10, true)
    at += 8 + size + (size & 1)
  }
  return null
}

function oggChannels(v: DataView): number | null {
  if (v.byteLength < 27) return null
  const p = 27 + v.getUint8(26) // 첫 페이지 머리 + 조각 표 = 첫 패킷
  if (tag(v, p) === 'Opus' && tag(v, p + 4) === 'Head' && p + 9 < v.byteLength) return v.getUint8(p + 9)
  if (v.getUint8(p) === 1 && tag(v, p + 1) === 'vorb' && p + 11 < v.byteLength) return v.getUint8(p + 11)
  return null
}

async function mp4Channels(file: Blob): Promise<number | null> {
  // 맨 위 상자를 머리만 읽으며 moov를 찾는다(파일 끝에 있을 수도 있다)
  for (let at = 0, n = 0; at + 8 <= file.size && n < MAX_TOP_BOXES; n++) {
    const h = await bytesOf(file, at, at + 16)
    let size = h.getUint32(0)
    if (size === 1 && h.byteLength >= 16) size = Number(h.getBigUint64(8))
    else if (size === 0) size = file.size - at
    if (size < 8) return null
    if (tag(h, 4) === 'moov') return size > MAX_MOOV_BYTES ? null : maxAudioChannels(await bytesOf(file, at, at + size), 8, size)
    at += size
  }
  return null
}

/** [start, end) 안의 상자를 따라 stsd의 오디오 항목 채널 수 중 가장 큰 값 */
function maxAudioChannels(v: DataView, start: number, end: number): number | null {
  let best: number | null = null
  const take = (n: number | null) => {
    if (n !== null && (best === null || n > best)) best = n
  }
  for (let at = start; at + 8 <= Math.min(end, v.byteLength); ) {
    const size = v.getUint32(at)
    const type = tag(v, at + 4)
    if (size < 8) break
    if (MP4_PATH.has(type)) take(maxAudioChannels(v, at + 8, at + size))
    else if (type === 'stsd') {
      // fullbox(4) + 항목 수(4), 항목마다 크기·형식(8) + 예약·참조(8) + 버전 등(8) + 채널 수(2)
      for (let e = at + 16, i = v.getUint32(at + 12); i > 0 && e + 26 <= Math.min(at + size, v.byteLength); i--) {
        if (MP4_AUDIO.has(tag(v, e + 4))) take(v.getUint16(e + 24))
        const entry = v.getUint32(e)
        if (entry < 8) break
        e += entry
      }
    }
    at += size
  }
  return best
}
