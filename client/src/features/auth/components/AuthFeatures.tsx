import { Icon, type IconName } from '../../../shared/ui/kit'
import styles from './AuthFeatures.module.css'

const FEATURES: readonly { icon: IconName; title: string; text: string }[] = [
  { icon: 'users', title: '합주실 생성', text: '로그인하여 자신만의 합주실을 만들고 친구들을 초대하세요.' },
  { icon: 'mic', title: '실시간 협업', text: '초저지연 오디오로 전 세계 음악가들과 함께 연주하세요.' },
  { icon: 'send', title: '녹음 & 공유', text: '세션을 녹음하고 커뮤니티와 공유하세요.' },
]

/** 로그인 화면 아래의 서비스 소개 셋 */
export function AuthFeatures() {
  return (
    <ul className={styles.features}>
      {FEATURES.map(({ icon, title, text }) => (
        <li key={title} className={styles.feature}>
          <h2 className={styles.title}>
            <Icon name={icon} className={styles.icon} />
            {title}
          </h2>
          <p className={styles.text}>{text}</p>
        </li>
      ))}
    </ul>
  )
}
