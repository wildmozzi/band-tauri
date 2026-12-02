import { RecordingView } from './components/RecordingView'
import { useRecordingStudio } from './useRecordingStudio'

/** 브라우저 녹음 데모: 녹음 상태와 동작(useRecordingStudio)을 화면(components/RecordingView)에 잇는다 */
export function Recording() {
  return <RecordingView studio={useRecordingStudio()} />
}
