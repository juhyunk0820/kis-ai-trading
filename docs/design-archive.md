# 설계 기록과 시안 보관함

이 프로젝트에서 만든 설계 문서와 화면 시안을 저장소 안에 모아 둔 곳이다. 원본은 claude.ai 문서와 디자인 캔버스이며, 2026-12-11 기준 내용을 그대로 옮겼다. 이 문서의 현재·다음 단계는 당시 기준이다. 최신 기능은 [문서 목차](README.md), [변경 이력](../CHANGELOG.md), [검토 결과](review/README.md)에서 확인한다.

## 보관 방식

| 무엇 | 어디에 | 형식 |
|---|---|---|
| 설계 문서 본문 | `docs/design-notes/<날짜>-<주제>.md` | 마크다운. 검색과 변경 비교가 된다 |
| 그림이 들어간 설계 문서 | 같은 이름의 `.pdf` | 마크다운으로 옮기면 빠지는 구조도까지 담은 인쇄본 |
| 화면 시안 원본 | `design/mockups/<날짜>-<주제>/<화면>.html` | 스크립트 없이 브라우저로 바로 열리는 정적 HTML (예시 데이터) |
| 화면 시안 이미지 | 같은 폴더의 `<화면>.jpg` | 2배 해상도 캡처 |
| 구현 후 실제 화면 | 시안 폴더의 `implemented/` | 로컬 검증 서버의 합성 데이터 캡처 |

시안 HTML은 Google Fonts의 Noto Sans KR을 불러온다. 인터넷이 없으면 시스템 글꼴로 보인다. 마크다운 본문의 `[embedded content: …]` 자리는 구조도가 있던 곳이며, 그림은 같은 이름의 PDF에서 볼 수 있다.

## 설계 문서

이전 화면 시안부터 후속 설계까지 순서대로 살펴보려면 아래 문서를 연다.

- [v0.4.0 성과 평가](design-notes/v0.4.0/README.md) · [v0.5.0 AI 운영](design-notes/v0.5.0/README.md) · [v0.6.0 금융 온톨로지](design-notes/v0.6.0/README.md)
- [v0.7.0 근거 검색](design-notes/v0.7.0/README.md) · [검색 구조](design-notes/v0.7.0/architecture.md) · [비교 기준](design-notes/v0.7.0/evaluation.md) · [검증 기록](design-notes/v0.7.0/validation.md)
- [v0.8.0 장전 비교 검증](design-notes/v0.8.0/validation.md) · [v0.9.0 장후 점검 검증](design-notes/v0.9.0/validation.md)

| 날짜 | 문서 | 내용 | 구현 상태 |
|---|---|---|---|
| 12-07 | [esi-trade 분석과 자동매매 재설계](design-notes/2026-12-07-renewal-design.md) ([PDF](design-notes/2026-12-07-renewal-design.pdf)) | esi-trade 기능 분류, 6메뉴 정보 구조, 네이비 색 체계, 차트·전략·백테스트·시그널, 피드백 루프, 단계별 순서 | 1~6단계와 피드백 루프 구현 (PR #4~#22). 남은 것: 구루 "따라 샀다면?" 백테스트 |
| 12-07 | [esi-trade 역공학 분석(REA)과 설계 비교](design-notes/2026-12-07-esi-rea.md) | esi 메뉴 약 120개와 종목 상세 블록 조사, 설계에서 빠졌던 기능군 | DART 위험 공시 필터(#5), 공시 보드(#16), 재무 체력(#17), 업종 흐름(#69) 반영 |
| 12-08 | [가격 차트 REA 분석](design-notes/2026-12-08-chart-rea.md) | esi-trade, TradingView, 증권사 차트 방식 비교 | 캔버스 차트와 과거 이어 불러오기 (#24). 남은 것: 봉 합치기 전환, RSI·볼린저 영역 |
| 12-08 | [esi-trade 비교: 시그널·전략 개선안](design-notes/2026-12-08-signals-strategy-vs-esi.md) ([PDF](design-notes/2026-12-08-signals-strategy-vs-esi.pdf)) | 시그널·전략 화면의 이해도 비교와 개선 방향 | 추천 전략(#46), 전략 보관함(#49), 전략 채택(#52), 실행 라우터(#53), 정기 매수(#73) |
| 12-08 | [AX 총괄 AI와 주문 체계 재설계](design-notes/2026-12-08-ax-supervisor-orders.md) ([PDF](design-notes/2026-12-08-ax-supervisor-orders.pdf)) | 자율·지시·제안 주문 분류, 위임 한도, 총괄 AI와 담당 AI, 연결 구조 | 1~6단계 전부 구현 (#38~#40, #44, #47, #48). [주문 분류](order-classes.md), [AX 연결 기반](ax-connection.md) |
| 12-08 | [남은 작업과 개선 방향](design-notes/2026-12-08-roadmap-perf.md) | 배포 시간, 성능, AX 방향 비교, 권장 순서 | 화면 갱신 최적화(#67), 홈 정리(#68), 업종 흐름(#69). 남은 것: 아래 "다음 후보" |
| 12-11 | [AX에 LLMOps 적용 설계](design-notes/2026-12-11-llmops.md) ([PDF](design-notes/2026-12-11-llmops.pdf)) | AI 호출 기록, 프롬프트 버전, 평가, 그림자 운영과 승격, RAG 지식 저장소, 앱 전용 MCP, 저장소·R2 백업 | 1~3단계와 RAG·MCP·R2 백업 구현 (#76, #78, #79, #81). [AI 운영 문서](llmops.md). 남은 것: 4~7단계 |
| 12-11 | [앱 데이터 이해 계층과 MCP 확장 설계](design-notes/2026-12-11-semantic-layer-mcp.md) ([PDF](design-notes/2026-12-11-semantic-layer-mcp.pdf)) | 테이블 관계를 AI가 이해하게 하는 공통 계층(엔티티 카탈로그, ref, 복합 조회, 플레이북), MCP는 그 문 하나, 중복 정리, 화면 반영 | 구현 (2026-12-11, [앱 데이터 이해 계층](semantic-layer.md)). 남은 것: 평가 실제 실행, AX 참고 자료 줄이기 |

## 화면 시안

### 2026-12-07 앱 리뉴얼 (9화면)

[폴더](../design/mockups/2026-12-07-renewal/) · 홈, 시그널, 종목 차트, 전략, 시장, 내 투자, 봇, 구루 포트폴리오, 설정

| 화면 | 시안 | 실제 앱 |
|---|---|---|
| ① 홈 | [main](../design/mockups/2026-12-07-renewal/main.jpg) | 홈 카드 5개 (#68) |
| ② 시그널 | [signals](../design/mockups/2026-12-07-renewal/signals.jpg) | 시그널 화면 (#12, #13, #43) |
| ③ 종목 차트 | [chart](../design/mockups/2026-12-07-renewal/chart.jpg) | 캔버스 차트 (#24), 재무 체력 (#17) |
| ④ 전략 | [strategy](../design/mockups/2026-12-07-renewal/strategy.jpg) | 전략 만들기·보관함·백테스트 (#9~#11, #49) |
| ⑤ 시장 | [market](../design/mockups/2026-12-07-renewal/market.jpg) | 시장 시세·개관 (#6, #8), 업종 흐름 (#69) |
| ⑥ 내 투자 | [portfolio](../design/mockups/2026-12-07-renewal/portfolio.jpg) | 보유·체결·성적표·일지 (#18, #22) |
| ⑦ 봇 | [bots](../design/mockups/2026-12-07-renewal/bots.jpg) | 전략 채택과 자동·알림 실행 (#52, #53) |
| ⑧ 구루 포트폴리오 | [gurus](../design/mockups/2026-12-07-renewal/gurus.jpg) | 13F 보유 화면 (#15). "따라 샀다면?" 백테스트는 아직 없음 |
| ⑨ 설정 | [settings](../design/mockups/2026-12-07-renewal/settings.jpg) | 위임 한도·일시중지·위험 공시 필터 (#5, #38) |

### 2026-12-11 AI 운영(LLMOps) (6화면)

[폴더](../design/mockups/2026-12-11-llmops/) · 실제 구현 화면은 [implemented/](../design/mockups/2026-12-11-llmops/implemented/)

| 화면 | 시안 | 실제 앱 (설정 › AI 운영) |
|---|---|---|
| 1. AI 운영 개요 | [main](../design/mockups/2026-12-11-llmops/main.jpg) | [개요 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-overview.jpg) |
| 2. 트레이스 상세 | [trace](../design/mockups/2026-12-11-llmops/trace.jpg) | [기록 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-traces.jpg) |
| 3. 프롬프트 버전과 평가 | [versions](../design/mockups/2026-12-11-llmops/versions.jpg) | [버전 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-versions.jpg). 평가 점수·그림자 비교는 아직 없음 |
| 4. AX 패널 승격 카드 | [axpanel](../design/mockups/2026-12-11-llmops/axpanel.jpg) | 아직 없음 (승격 단계). 담당 AI 탭에 [저장소 줄](../design/mockups/2026-12-11-llmops/implemented/web-dock-current.jpg)만 추가 |
| 5. 지식 저장소 | [knowledge](../design/mockups/2026-12-11-llmops/knowledge.jpg) | [지식 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-knowledge.jpg) |
| 6. 외부 AI 연결 | [mcp](../design/mockups/2026-12-11-llmops/mcp.jpg) | [연결 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-mcp.jpg) |
| (추가) 저장소 | 문서에만 있음 | [저장소 탭](../design/mockups/2026-12-11-llmops/implemented/ai-ops-storage.jpg) |

이전 시안 이미지(초기 Windows·Android 비교, 앱 흐름도)는 [설계 그래프](design-graph.md)에 있다.

## 2026년 12월 11일에 남았던 후보

후속 버전에서 [모델 비교와 운영](ax/README.md), [앱 자체 업데이트](releases.md) 등이 추가되었다. 아래는 당시 논의 목록이다.

- LLMOps 4단계 평가 세트와 오프라인 평가, 5단계 그림자 운영과 AX 승격 카드, 6단계 역할별 비용 한도, 7단계 개선 제안 자동화
- 구루 "따라 샀다면?" 백테스트 (13F·미국 일봉 수집 뒤)
- 차트 봉 합치기 전환 애니메이션, RSI·볼린저 영역, 백테스트 매매 지점 마커
- 릴리스 PR의 Windows 빌드 생략과 경로 필터, 앱 자체 업데이트 확인, 무거운 작업자 분리, 얇은 WebView2 껍데기
