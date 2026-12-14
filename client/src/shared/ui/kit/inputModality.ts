/**
 * 마지막 입력이 키보드였는지. 포커스가 키보드로 옮겨 온 것인지 가릴 때 쓴다 —
 * :focus-visible은 빌드 하한의 일부 브라우저(Safari 15.3 이하)에 없어 그것만으로는 가릴 수 없다.
 * 문서에 듣는 것은 한 번만 건다. 아무 입력도 없었으면(스크립트가 옮긴 포커스) 키보드로 본다.
 */
let keyboard = true
let watching = false

/** 입력을 듣기 시작한다(여러 번 불러도 한 번만). 포커스가 오기 전에 — 부품이 뜰 때 — 부른다 */
export function watchInputModality(): void {
  if (watching || typeof document === 'undefined') return
  watching = true
  document.addEventListener('keydown', () => (keyboard = true), true)
  // 마우스·터치·펜. 누르는 순간에 포커스가 옮겨 가므로 pointerdown에서 바꾼다
  document.addEventListener('pointerdown', () => (keyboard = false), true)
}

export function lastInputWasKeyboard(): boolean {
  return keyboard
}
