# 화면 시안 보관소

Claude Design으로 만든 화면 시안을 저장소에 옮겨 둔 곳이다. 원본은 claude.ai 아티팩트라 로그인해야 볼 수 있고 나중에 바뀌거나 사라질 수 있어서, 2026-12-11 시점의 원본 HTML과 PNG를 함께 남긴다.

| 묶음 | 원본 아티팩트 | 화면 | 구현 |
|---|---|---|---|
| [app-redesign](app-redesign/) | KIS AI Trading 설계 시뮬레이션 (`claude.ai/artifact/HZyy3LFhn3CJDWHEzUkyhs`) | ① 홈 ② 시그널 ③ 종목 차트 ④ 전략 ⑤ 시장 ⑥ 내 투자 ⑦ 시그널›봇 ⑧ 시장›구루 포트폴리오 ⑨ 설정 (1440px 폭) | 목표 화면이다. 홈 정리, 업종 흐름, 정기 매수 전략 같은 일부만 앱에 들어갔다. 지금 앱의 범위는 [구현 현황](../../docs/implementation.md)을 본다 |
| [ax-llmops](ax-llmops/) | AX LLMOps 화면 시안 (`claude.ai/artifact/3i7r6g91mWTW1dzPmkLdQp`) | 1 AI 운영 개요 2 트레이스 상세 3 프롬프트 버전과 평가 4 AX 패널 5 지식 저장소 6 외부 AI 연결 (1280×900, AX 패널만 440×900) | 설정 › AI 운영과 AX 담당 AI 탭으로 구현했다. 평가 세트, 그림자 운영, 승격 카드는 아직 없다. [AI 운영 문서](../../docs/llmops.md) |

설계의 근거와 결정은 [설계 문서 보관본](../../docs/design/)에 있다.

## 폴더 구성

```
design/mockups/
  support.js              시안 HTML을 오프라인에서 그리는 작은 런타임
  <묶음>/source/*.dc.html  시안 원본 (화면 하나에 파일 하나)
  <묶음>/source/canvas.json 원본 캔버스의 보드 순서·제목·크기
  <묶음>/previews/*.png    헤드리스 Chrome으로 찍은 화면 (보드 크기 그대로)
```

## 보는 법

- 그림만 볼 때: `previews/`의 PNG를 연다. GitHub에서도 바로 보인다.
- 움직이는 시안: `source/*.dc.html`을 브라우저로 연다. 파일이 `../../support.js`를 불러 템플릿(`{{값}}`, `sc-for`, `sc-if`)과 클릭 동작을 그린다. 네트워크가 필요 없다.
- 시안의 숫자와 종목은 모두 예시다. 실제 계좌나 시세가 아니다.

## PNG 다시 찍기

시안을 고쳤으면 같은 크기로 다시 찍는다. 크기는 `canvas.json`의 보드 크기다.

```powershell
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$src = Resolve-Path design\mockups\ax-llmops\source\Main.dc.html
$out = "$PWD\design\mockups\ax-llmops\previews\Main.png"
Start-Process -Wait -FilePath $chrome -ArgumentList '--headless=new','--disable-gpu','--hide-scrollbars','--force-device-scale-factor=1','--virtual-time-budget=8000','--window-size=1280,900',"--screenshot=$out","file:///$($src -replace '\\','/')"
```

`Start-Process -Wait`로 실행한다. `&`로 부르면 Chrome이 파일을 쓰기 전에 명령이 끝난다.

## 원본과의 차이

- 원본은 Claude Design 런타임의 `support.js`를 같은 폴더에서 불렀다. 여기서는 공용 `../../support.js`(이 저장소에서 새로 쓴 호환 런타임)를 부르도록 경로만 바꿨다.
- `support.js`는 이 시안들이 쓰는 문법만 다룬다(`<helmet>`, `{{a.b}}`, `sc-for … as`, `sc-if value`, `onClick` 같은 `on*` 속성, `setState`). 원본 편집기의 다른 기능은 없다.
