/**
 * 연주자 전용 UI 묶음(지연 로드) — 연주 중(데스크톱 앱)에만 그리는 조각: 내 채널, 공유 메트로놈, 음원 함께 재생, 엔진 멀티트랙 녹음, 엔진 진단.
 * 웹 관람 첫 묶음에서 빼려고 performerUiLoader가 동적 import한다. 이 파일을 정적으로 import하지 말 것(performerUiLoader로만).
 */
export { BackingSection } from './BackingSection'
export { EngineDiagnostics } from './EngineDiagnostics'
export { EngineRecording } from './EngineRecording'
export { MetronomeSection } from './MetronomeSection'
export { MyStrip } from './MyStrip'
