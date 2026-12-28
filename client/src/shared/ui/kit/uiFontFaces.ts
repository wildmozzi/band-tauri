// 글꼴 @font-face 선언(UI A+): 한글 Gothic A1(unicode-range로 나눈 한글 조각 + 라틴, 굵기 2개 — tokens.css의 --ui-weight-regular·bold),
// 숫자·영문 라벨 Barlow Semi Condensed(라틴 500·600), 표시창 숫자 Doto(라틴 900). CSS만 해도 크므로 지연 묶음으로 둔다 — loadUiFonts()로만 부른다.
// 글꼴 파일은 쓰인 글자가 있는 조각만 브라우저가 받는다(내려받는 양은 e2e/tools/font-cost.mjs로 잰다).
// Gothic A1은 굵기 파일(400.css)로 받는다 — korean-400.css는 조각으로 나누지 않은 한 파일(221 kB)이라 쓰지 않는다
import '@fontsource/gothic-a1/400.css'
import '@fontsource/gothic-a1/600.css'
import '@fontsource/barlow-semi-condensed/latin-500.css'
import '@fontsource/barlow-semi-condensed/latin-600.css'
import '@fontsource/doto/latin-900.css'
