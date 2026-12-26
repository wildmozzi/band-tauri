import { useState } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Avatar.module.css'

export interface AvatarProps {
  name: string
  /** 사진 주소. 없거나 불러오지 못하면 이름 첫 글자 */
  src?: string | null
  /** sm 24 · md 32 · lg 40 · xl 72 px */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** 옆에 이름 글자가 없을 때의 이름. 없으면 장식으로 본다 */
  label?: string
  className?: string
}

const SIZE = { sm: styles.sm, md: undefined, lg: styles.lg, xl: styles.xl } satisfies Record<NonNullable<AvatarProps['size']>, string | undefined>

export function Avatar({ name, src, size = 'md', label, className }: AvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const photo = src && src !== failedSrc ? src : null
  return (
    <span
      className={cx(base.text, styles.avatar, SIZE[size], className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {photo ? (
        <img
          className={styles.photo}
          // 아래 셋은 src보다 먼저 적는다: React는 적힌 순서로 속성을 넣고, WebKit은 src가 들어가는 순간 요청을 시작한다 —
          // 뒤에 두면 그 요청에 보던 화면 주소(Referer)가 실리고 lazy도 듣지 않는다(e2e web-viewer가 본다)
          loading="lazy"
          decoding="async"
          // 사진 저장소 로그에 보던 화면 주소(방 주소)가 남지 않게
          referrerPolicy="no-referrer"
          src={photo}
          alt=""
          draggable={false}
          onError={() => setFailedSrc(photo)}
        />
      ) : (
        (Array.from(name.trim())[0] ?? '?').toUpperCase()
      )}
    </span>
  )
}
