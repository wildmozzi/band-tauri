/**
 * 프로필 사진을 올리기 전에 브라우저에서 줄인다 (P2-32 P1, performer-display-design 3.5절).
 * 합주실에서 24~32px로 보일 그림을 연주자 수만큼 받으므로 원본(최대 2MB) 대신 256×256 webp(어림 10~30 kB)를 올린다.
 * 가운데를 정사각형으로 자른다 — 화면의 Avatar가 `object-fit: cover`라 보이는 모습은 원본과 같다.
 * 줄이지 못하면(디코드 실패, 캔버스·webp 인코딩 없음, 줄인 것이 더 큼) **원본을 그대로 돌려준다** — 올리기는 막지 않는다.
 * 서버 검사(형식·크기·매직 바이트)는 그대로다: 결과는 webp이고 원본보다 작다.
 */

/** 줄인 사진의 한 변(px). 화면에서 가장 크게 쓰는 곳(프로필 xl)의 2배 화면까지 덮는다 */
export const AVATAR_OUTPUT_PX = 256
export const AVATAR_OUTPUT_TYPE = 'image/webp'
const AVATAR_OUTPUT_QUALITY = 0.85

/** 디코드한 그림 — ImageBitmap·HTMLImageElement 공통으로 쓰는 것만 */
interface DecodedImage {
  source: CanvasImageSource
  width: number
  height: number
  close(): void
}

/** 브라우저 기능 — 시험에서 바꿔 끼운다 */
export interface DownscaleEnv {
  decode(file: File): Promise<DecodedImage>
  createCanvas(size: number): HTMLCanvasElement
}

async function decode(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    // from-image: 휴대폰 사진의 EXIF 회전을 적용한다 (캔버스로 다시 그리면 EXIF가 사라지므로 여기서 돌려 둔다)
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const browserEnv: DownscaleEnv = {
  decode,
  createCanvas(size) {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    return canvas
  },
}

/** 가운데 정사각형: 원본에서 잘라 낼 자리 */
export function centerSquare(width: number, height: number): { sx: number; sy: number; side: number } {
  const side = Math.min(width, height)
  return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side }
}

async function render(file: File, env: DownscaleEnv): Promise<File | null> {
  const image = await env.decode(file)
  try {
    const { sx, sy, side } = centerSquare(image.width, image.height)
    if (side <= 0) return null
    // 작은 그림은 키우지 않는다
    const out = Math.min(AVATAR_OUTPUT_PX, side)
    const canvas = env.createCanvas(out)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image.source, sx, sy, side, side, 0, 0, out, out)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, AVATAR_OUTPUT_TYPE, AVATAR_OUTPUT_QUALITY))
    // webp 인코딩이 없는 브라우저는 png를 준다 — 서버가 준 key 확장자·형식과 어긋나지 않게 webp일 때만 쓴다
    if (!blob || blob.type !== AVATAR_OUTPUT_TYPE || blob.size <= 0 || blob.size >= file.size) return null
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.webp', { type: AVATAR_OUTPUT_TYPE })
  } finally {
    image.close()
  }
}

/** 256×256 이하 webp로 줄인 파일. 줄이지 못했거나 이득이 없으면 받은 파일 그대로 */
export async function downscaleAvatar(file: File, env: DownscaleEnv = browserEnv): Promise<File> {
  try {
    return (await render(file, env)) ?? file
  } catch (err) {
    console.warn('프로필 사진 줄이기 실패 — 원본을 올립니다:', err)
    return file
  }
}
