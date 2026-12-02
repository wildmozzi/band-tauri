import { MixLabView } from './components/MixLabView'
import { useMixLab } from './useMixLab'

/** 믹스 연습 데모: 트랙 값·프리셋(useMixLab)을 화면(components/MixLabView)에 잇는다 */
export function MixLab() {
  return <MixLabView mix={useMixLab()} />
}
