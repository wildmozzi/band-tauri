import { Link, useLocation } from 'react-router-dom'
import { uiButtonClass, uiText } from '../shared/ui/kit/core'
import { cx } from '../shared/ui/cx'
import styles from './NotFound.module.css'

/** 없는 경로 (P3-12 ⑦) */
export function NotFound() {
  const { pathname } = useLocation()
  return (
    <section className={cx(uiText, styles.page)} aria-labelledby="not-found-title">
      <p className={styles.code}>404</p>
      <h1 id="not-found-title" className={styles.title}>
        페이지를 찾을 수 없습니다
      </h1>
      <p className={styles.text}>
        요청한 주소 <code className={styles.path}>{pathname}</code>에 해당하는 화면이 없습니다. 주소를 다시 확인해 주세요.
      </p>
      <div className={styles.actions}>
        <Link to="/" className={uiButtonClass({ variant: 'primary', touch: true })}>
          홈으로
        </Link>
        <Link to="/rooms" className={uiButtonClass({ touch: true })}>
          합주실 찾기
        </Link>
      </div>
    </section>
  )
}
