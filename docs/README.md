# 문서 안내

문서는 세 갈래다. **현재 문서**는 지금 코드가 하는 일을 적고 코드와 함께 고친다. **설계 보관본**과 **시안 보관소**는 결정 당시의 기록이라 고치지 않는다. 둘이 다르면 현재 문서와 코드가 맞다.

## 현재 문서

| 문서 | 내용 |
|---|---|
| [README](../README.md) | 외부인용 소개, 주요 기능, 지금 상태 |
| [구현 현황](implementation.md) | 기능별 동작 규칙과 API, 단계별 검증, 구현 범위표 |
| [주문 분류와 위임 한도](order-classes.md) | 자율·지시·제안, 위임 한도, 실행 라우터 |
| [AX 연결 기반](ax-connection.md) | 이벤트 기록, 도구·카드 등록부, 총괄 AI, 담당 AI, 보고서 일정 |
| [AX 채팅 주문과 평가서 개선안](ax-order-report-design.md) | 대화 주문 해석과 복합 요청 |
| [AI 운영(LLMOps)](llmops.md) | 호출 기록(트레이스), 프롬프트 버전, 지식 저장소(RAG), 앱 전용 MCP, R2 백업, 설정 › AI 운영 화면 |
| [전략 설정 테스트](strategy-testing.md) | 장전 AI 후보 조건과 프롬프트를 시험하는 절차 |
| [설계 그래프](design-graph.md) | 앱 흐름도, 기능 관계도와 Graphify 조회법 |
| [홈 서버 운영](../ops/README.md) | 실행, 키 등록, R2·RAG·MCP 운영, 자동 배포와 문제 해결 |

## 설계 보관본 ([design/](design/))

claude.ai 설계 문서를 2026-12-11에 마크다운으로 옮긴 것이다. 원본의 다이어그램 위젯은 마크다운으로 옮길 수 없어 "그림 생략" 한 줄로 남겼다.

| 날짜 | 문서 | 무엇을 정했나 | 이어진 구현 |
|---|---|---|---|
| 12-07 | [esi-trade 역공학 분석(REA)과 설계 비교](design/2026-12-07-esi-trade-rea.md) | 참고 서비스의 화면·API·데이터 출처 분석, 우리 설계에 없는 기능 목록 | 시장 정보 화면, 이벤트 캘린더 |
| 12-07 | [esi-trade 분석과 자동매매 재설계](design/2026-12-07-esi-trade-redesign.md) | 전략 → 검증 → 시그널 → 실행 → 성과 → 다음 판단으로 이어지는 구조 | 시그널·추천 전략·채택 단계 |
| 12-08 | [가격 차트 REA 분석](design/2026-12-08-price-chart-rea.md) | 차트를 Lightweight Charts로 바꾸고 과거 봉을 끝에서 이어 붙이는 방식 | 웹·Windows 공용 가격 차트 |
| 12-08 | [시그널·전략 개선안](design/2026-12-08-signals-strategy-plan.md) | 시그널 = 시장 전체 신호, 추천 전략 자동 생성, 채택 → 자동매매 | 시그널·추천 전략·채택·실행 라우터 |
| 12-08 | [AX 총괄 AI와 주문 체계 재설계](design/2026-12-08-ax-supervisor-order-redesign.md) | 자율·지시·제안 주문, 위임 한도, 총괄 AI와 담당 AI | 주문 분류, 위임 한도, AX 도구·카드 등록부 |
| 12-08 | [남은 작업과 개선 방향](design/2026-12-08-remaining-work.md) | 실제 확인이 남은 일, 배포·성능·AX 구조 개선 순서 | 스냅샷 알림·웹 압축, 배포 개선 |
| 12-11 | [AX에 LLMOps 적용](design/2026-12-11-ax-llmops.md) | 호출 기록 → 채점 → 승격, 지식 저장소, 앱 전용 MCP, R2 저장소 | [AI 운영](llmops.md) 1~6절 (평가·승격은 다음 단계) |

## 시안 보관소 ([../design/](../design/))

| 위치 | 내용 |
|---|---|
| [design/mockups/](../design/mockups/) | Claude Design 시안 원본(HTML)과 PNG: 앱 전체 재설계 9화면, AX LLMOps 6화면. 보는 법과 다시 찍는 법 포함 |
| [design/index.html](../design/index.html) | 초기 대시보드 시안 5종(a~e) 비교 화면 |
| [design/architecture.html](../design/architecture.html), [app-flow.html](../design/app-flow.html), [graph.html](../design/graph.html) | 기능 설계서, 앱 흐름도, 기능 관계도 |
| [screenshots/](screenshots/) | README에 쓰는 실제 앱 화면(합성 계좌) |
