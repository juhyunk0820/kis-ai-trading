# esi-trade 역공학 분석(REA)과 설계 비교

> 보관본. 원본은 Claude 설계 문서(`claude.ai/artifact/5aKzwDbLbMe43pMa2sm8B5`)이고 2026-12-11에 이 저장소로 옮겼습니다. 작성 당시의 판단과 계획을 그대로 둡니다. 지금 구현 상태는 [docs/README.md](../README.md)의 현재 문서를 보세요.

Dec 7, 2026 · @Juhkang

## 요약

- **방법:** 역공학 분석(Reverse Engineering Analysis). 2026-12-07 밤에 esi-trade.vercel.app을 브라우저로 열어 페이지 구조, 네트워크 요청, API 응답 구조·캐시 헤더, 화면의 출처 문구, 메뉴 JSON(`/api/menu`), 종목 상세 두 곳(미국 NVDA, 국내 삼성전자)을 확인했습니다. 서버 코드는 볼 수 없으므로 서버 쪽 동작은 응답으로 미루어 본 추정입니다.
- **규모:** 홈 섹션 58개, 메뉴 별도 페이지 약 120개, 종목 상세 블록 40\~60개. 홈은 API 38개, 종목 상세는 미국 66개·국내 38개의 API를 부릅니다.
- **구조:** Next.js + Vercel. 섹션마다 화면에 들어올 때 API를 부르고, 응답은 Vercel CDN에 캐시합니다. 모든 응답에 기준 시각과 `errors`를 붙여 화면에 출처와 실패를 보여줍니다.
- **데이터:** 증권사 API는 쓰지 않습니다. 가격은 대부분 야후 파이낸스(비공식), 공시·재무·매크로는 SEC·DART·FRED 같은 공식 무료 API입니다.
- **지난 설계와의 차이:** 지난 분석은 홈 섹션과 별도 페이지 15개 정도만 다뤘습니다. 이번에 메뉴와 종목 상세를 열어 보니 **설계에 전혀 언급되지 않은 기능이 약 45묶음** 있었습니다(공시 보드 43개, 재무 도구 30개는 묶어서 셈). 그중 8개는 핵심, 7개는 제외, 나머지는 변형이나 나중으로 제안합니다.
- **가장 큰 발견:** 국내 위험 공시(상장폐지·관리종목, 횡령·배임, 감자, CB·유상증자, 주식담보, 조회공시)는 화면보다 **자동매매 위험 규칙**으로 쓰는 것이 우리 앱에 가장 쓸모 있습니다. DART만으로 만들 수 있습니다.

## 기술 구조

2026-12-07 밤(KST)에 브라우저로 직접 열어 페이지 소스, 네트워크 요청, API 응답 헤더를 확인했습니다. 서버 코드는 볼 수 없으므로 서버 쪽 동작은 응답으로 미루어 본 추정입니다.

| 영역 | 확인한 내용 | 근거 |
| --- | --- | --- |
| 프레임워크 | Next.js App Router (서버 컴포넌트 스트리밍) | `/_next/static/chunks`, `window.__next_f` |
| 호스팅 | Vercel. API도 같은 도메인의 서버리스 함수 | `esi-trade.vercel.app/api/*`, `x-vercel-cache` 헤더 |
| 화면 로딩 | 홈 한 페이지에 섹션 58개(코인 패널 포함). 섹션이 화면에 들어올 때 해당 API를 부름 | "이 영역에 도착하면 내용을 불러옵니다" 문구, 스크롤에 따라 요청 발생 |
| 캐시 | 대부분 `cache-control: public` + Vercel CDN 캐시(HIT·STALE). 시세성 API는 `max-age=0, must-revalidate`, 환율은 `max-age=1800`. 갱신 실패 시 이전 저장분을 `stale: true`로 표시 | 응답 헤더, 응답의 `stale`·`errors` 필드 |
| 응답 형태 | 모든 API가 `updatedAt`(또는 `generatedAt`·`asOf`)과 `errors` 배열을 함께 돌려줌 → 화면에 기준 시각·실패 항목 표시 | 응답 JSON 최상위 키 |
| 무거운 응답 | 환율 보드 약 2.0MB, 금리 약 0.96MB, 업종 랭킹 약 0.98MB, HTML 약 1.3MB | 응답 크기 |
| 계정 | 로그인 없이 사용, 선택적으로 Google 로그인 | `/api/auth/me`, `/api/auth/google/start` |
| 알림 | 웹 푸시(VAPID 공개키), 봇 팔로우 시 디스코드·슬랙·텔레그램, SEC 새 공시 알림 | `/api/push/key`, 리더보드·공시 섹션 문구 |
| 개인 데이터 | 관심종목·매매일지·알림은 브라우저 저장소. 기기 이동은 "백업 코드" | `#backup`, `#signal-alerts` "이 브라우저에서 만든 알림" |
| 메뉴 | 메뉴 전체를 `/api/menu` JSON으로 내려줌(추천 8 + 그룹 8개, 링크 약 140개) | `/api/menu` 응답 |
| 차트 | Lightweight Charts 기반 차트 작업실, 위젯은 iframe | 이전 분석, `/chart/widgets` |

**우리 앱에 주는 시사점**

- `updatedAt` + `errors` + `stale`를 모든 응답에 넣는 패턴은 그대로 가져옵니다. 화면마다 "기준 시각·출처·실패 항목"을 보여줄 수 있습니다.
- 섹션 단위 지연 로딩과 서버 캐시(외부 API 결과를 DB에 저장하고 정해진 주기로 갱신)도 같은 방식으로 갑니다. 우리는 Vercel CDN 대신 PostgreSQL 캐시 테이블을 씁니다.
- 2MB짜리 응답은 피합니다. 차트 데이터는 기간을 잘라 받고, 표는 페이지를 나눕니다.

## 화면 구조

esi는 **홈 한 페이지(섹션 58개)** + **메뉴의 별도 페이지 약 120개** + **종목 상세 페이지**의 세 층입니다. 지난 설계 문서는 홈 섹션과 별도 페이지 15개 정도만 다뤘고, 이번에 `/api/menu`와 종목 상세 페이지를 열어 나머지를 찾았습니다.

### 1층: 홈 섹션 (스크롤 순서)

| 묶음 | 섹션 (`#id`) |
| --- | --- |
| 전략 | 전략을 말로 설명(`workbench`), 백테스트·라이브 데모(`demo`), 전략 라이브러리(`library`), 포트폴리오 백테스트(`portfolio`), 전략 조합(`combo`), 투자성향 테스트(`persona`) |
| 시그널·자동매매 | 오늘의 시그널(`signals`), SPY 레버리지 사다리(`spy-ladder`), 실전 돌리기 봇(`bots`), 실전·모의 랭킹(`leaderboard`) |
| 시장 심리·매크로 | 시장 온도계(`thermometer`), 연준 금리 경로 확률(`fed-path`), FOMC 날 시장 반응(`fomc-reactions`), 세계 증시·시간외(`world-markets`), 시장 폭(`breadth`), 실시간 인기 종목(`trending`), 52주 신고·신저·거래량 급증·갭(`highs-lows`), 이벤트 캘린더(`calendar`), 이번 주 실적(`earnings-week`), 미국 IPO(`ipo`), 금리·매크로(`rates`), 위험 게이지(`risk-gauges`), 미국 경제지표(`macro`), 미국 국채 입찰(`treasury-auctions`), CFTC 선물 포지션(`cot`), 환율(`fx`, `fx-panel-board`) |
| 코인 | 코인 시장(`crypto-premium`)과 하위 패널 8개(김프·개요·급등락·비트코인 네트워크·사이클·선물 심리·디파이·거래소 공지) |
| 시장 → 종목 | 시장 한눈에 보기(`heatmap`), 지수를 움직인 종목(`heatmap-contribution`), 업종 랭킹(`sectors`), 테마(`themes`), 종목 발굴(`screener`), 구루 포트폴리오(`gurus`, `gurus-selected-detail`), 관심종목(`watchlist`) |
| 내 투자 | 내 포트폴리오(`my-portfolio`), 배당 도구(`dividends`), 매매 성적표(`report`), 매매일지(`journal`), 알림 관리(`signal-alerts`), 백업 코드(`backup`) |
| 도구·학습 | 투자 계산기(`calculators`), 켈리 공식(`kelly`), 목표 자산 시뮬레이터(`goal`), 분석 실험실(`analysis`), 타임머신(`timemachine`), 차트 훈련소(`chart-game`), 용어 검색(`glossary-search`), FAQ(`faq`) |

### 2층: 메뉴의 별도 페이지 (`/api/menu` 기준)

| 메뉴 그룹 | 개수 | 내용 |
| --- | --- | --- |
| 추천 | 8 | 구루, 차트 작업실, 종목 찾기, 오늘의 종목 발견, 시장 브리핑, 오늘의 시그널, 전략 만들기, 내 활동 |
| 전략·시그널 | 4 | 공유 전략 갤러리(`/s`), 커뮤니티(`/community`), 오늘의 시그널, SPY 사다리 |
| 시장 정보 | 68 | 브리핑·리포트·구루·ETF 탐색기·업종·테마·발견, 차트 갤러리·스크립트·속도·위젯, **국내 공시 보드 25개**(희석·소송·시설투자·M&A·채무보증·횡령·사건사고·감자·조회공시·기준일·대표이사 변경·스톡옵션·분할합병·공개매수·경영권 매각·주식담보·금전대여·ADR·우선주 괴리·수주·밸류업·자사주·상폐 위험·지주사 NAV·잠정실적), **미국 공시 보드 18개**(위험 신호·구조조정·경영진 교체·위임장 대결·내부자 집단 매수·매도 계획·합병 스프레드·공개매수·FDA 달력·스핀오프·분할·자사주 매입·배당 변경·증자 경고·부채 만기·가이던스·정부 계약·지수 편입 후보), 실적 시즌, 개장 시간, 공모주, 환율, 김프, 코인 보유 상장사, 업종 로테이션, 특이 옵션, ETF 스크리너·겹침 |
| 계산·분석 | 42 | 종목 비교, 재무 분석 도구 약 30개(SBC·영업권·CEO 보수·수주잔고·좀비 기업·Z·M·F 점수·경고 신호·운전자본·R&D·Capex·주주환원·캐시 런웨이·마진·영업 레버리지·ROE 듀폰·ROIC·해자·성장 가속·연속 성장·이익의 질·세율·연금·순현금·자산주·리스 부채·이자 부담·넷넷·국내 재무 안정성), 퀀트·멀티팩터 순위, 페어 트레이딩, 자산배분 백테스트, 옵션 손익, 레버리지 ETF, 분배금 착시, 연말 양도세, 채권 계산기, 타임머신 |
| 내 투자 | 3 | 내 활동, 내 포트폴리오, 배당 도구 |
| 학습 | 5 | 모의투자 리그, 오를까 내릴까, 용어 사전, 기초 학습, 차트 훈련소 |

### 3층: 종목 상세 (`/symbols/{시장}/{코드}`)

한 종목에 블록이 40\~60개 붙습니다. 미국 NVDA는 API 66개, 국내 삼성전자는 API 38개를 불렀습니다.

- **공통:** 한눈에 보기, 상대강도 순위, 차트, 캔들 패턴·지지/저항, 차트 패턴 자동 감지와 과거 돌파 뒤 수익률, 비슷했던 과거 차트, 월별 계절성, 손익 흐름도, 재무 건전성(F·Z 점수), 위키백과 관심도, 배당 성장·안정성·배당락 회복, 분할 이력, 역대 최대 하락 구간, 변동성 가격 범위, 간단 전략 성적, 커뮤니티 아이디어, 가격·지표 알림, 같은 업종 비교, 소속 테마, 함께 보는 종목, 뉴스
- **미국만:** 팩터 성적표, 원화 수익률, SEC 공시와 새 공시 알림, Form 144, 실적 발표 후 반응, 재무제표 추이, 주주환원, 사업부·지역별 매출, PER·PBR 밴드, 10-K 위험 요인 변화, 적정 주가(DCF·그레이엄·PEG·역DCF), 애널리스트 등급 변경, FTD, 옵션(요약·IV 백분위·감마 노출·변동성 스마일·미결제약정), 이 종목을 담은 ETF
- **국내만:** DART 공시, 잠정실적, 수주 공시, 임원·주요주주 지분 변동, 5% 대량보유, 주주 구성, 직원·보수, 재무 요약(연간·분기), 증권사 컨센서스

## API 목록

홈 화면을 끝까지 내리며 호출된 API 38개를 직접 불러 응답 구조와 캐시를 확인했습니다. 종목 상세 API(미국 66개, 국내 38개)는 이름만 정리합니다. 캐시 열의 HIT·STALE은 Vercel CDN에 저장된 응답, MISS는 그 자리에서 계산한 응답입니다.

### 홈 화면 API

| API | 쓰는 섹션 | 응답 최상위 키 | 캐시·응답 시간 |
| --- | --- | --- | --- |
| `/api/briefing` | 상단 브리핑 | summary, assets, moods, sectors, movers, calendar, signals | HIT · 63ms |
| `/api/candles?market&symbol&tf` | 차트 | candles, symbol | MISS · 0.6초 · 85KB |
| `/api/embed-quotes?symbols` | 시세 띠 위젯 | items | — |
| `/api/signals` | 오늘의 시그널 | crypto, kr, us, errors | MISS · 3.9초 |
| `/api/spy-ladder` | SPY 사다리 | range, dates, r, rf | MISS · 2.6초 · 314KB |
| `/api/leaderboard` | 실전 랭킹 | entries, asOf | MISS |
| `/api/market-mood` | 시장 온도계 | crypto, kr, us | MISS · 1.9초 |
| `/api/buffett-indicator` · `/api/shiller-pe` · `/api/recession-signals` | 온도계 하위(버핏 지수·CAPE·침체 신호등) | us·kr / cape·quintiles·erp / yieldCurve·sahm·claims·highYield | HIT·STALE |
| `/api/fed-path` | 연준 금리 경로 | target, effr, meetings, contracts | HIT |
| `/api/fomc-reactions` | FOMC 반응 이력 | events, groups, upcoming | HIT · 81KB |
| `/api/fed-liquidity` · `/api/commodity-ratios` | 유동성·원자재 비율 | components, rows, correlations, regime | HIT |
| `/api/world-indices` · `/api/extended-movers` | 세계 증시·시간외 | indices / gainers, losers | HIT |
| `/api/breadth` | 시장 폭 | kr, us, historyReady | HIT |
| `/api/trending?market&sort` | 인기 종목 | rows, source | MISS · 1.2초 |
| `/api/highs-lows?market&kind` | 신고가·급증·갭 | rows, multiple, gap, coverage | HIT |
| `/api/earnings-week?week` | 이번 주 실적 | days, total, universeSize | MISS · 2.1초 |
| `/api/ipo?kind` | 미국 IPO | available, reason | 확인 시 400 오류 |
| `/api/rates` · `/api/risk-gauges` | 금리·위험 게이지 | series / termStructure, vixLevel, highYield, temperature | no-store · 962KB / HIT |
| `/api/macro` · `/api/treasury-auctions` · `/api/cot` | 경제지표·국채 입찰·COT | indicators / upcoming, coupons, bills / markets | HIT |
| `/api/fx/board` | 환율 | symbols, items | max-age=1800 · 약 2MB |
| `/api/heatmap?market&view` | 히트맵·지수 기여도 | tiles, up, down, contribution | MISS · 1.6초 |
| `/api/sectors?market` | 업종 랭킹 | rankings(1·20·60일), universeCount | MISS · 2.6초 · 982KB |
| `/api/themes?market` | 테마 | summaries, hasRoc5 | STALE |
| `/api/gurus` · `/api/gurus/{id}` · `/api/gurus/{id}/clone?top&weight&fee` | 구루·상세·따라 샀다면 | gurus, commonHoldings, commonExcludedGuruIds | HIT |
| `/api/crypto-premium` | 코인 | — | — |
| `/api/auth/me` · `/api/push/key` · `/api/menu` | 로그인 상태·웹 푸시 키·메뉴 | enabled, user / publicKey / featured, groups, shortcuts | no-store |

### 종목 상세 API (이름으로 본 역할)

- **시세·기술:** `candles`, `extended-quote`, `rs`, `factor-grades`, `chart-events`, `similar-chart`, `krw-return`, `earnings-move`, `valuation-band`
- **재무(미국, 대부분 `?ticker`):** `financials`, `fundamentals`, `income-flow`, `segment-revenue`, `margins`, `roe-dupont`, `net-cash`, `net-net`, `debt-maturity`, `lease-debt`, `interest-burden`, `tax-rates`, `operating-leverage`, `working-capital`, `rnd`, `us-capex`, `sbc`, `goodwill`, `backlog`, `pensions`, `cash-runway`, `earnings-quality`, `revenue-acceleration`, `shareholder-yield`, `zombies`, `us-balance-sheet`, `us-fin-lines`
- **공시·이벤트(미국):** `filings`, `form144`, `insider-plans`, `ceo-pay`, `us-proxy`, `us-exec-changes`, `us-restructuring`, `us-risk`, `us-dilution`, `us-fda-catalysts`, `us-tender-offers`, `merger-arb`, `buybacks`, `dividend-changes`, `guidance`
- **공시·이벤트(국내):** `kr-disclosures`, `kr-corp-events`, `kr-earnings`(+`/reaction`), `kr-contracts`, `kr-insider`, `kr-shareholders`, `kr-dilution`, `kr-tender-offers`, `kr-control-deals`, `kr-pledges`, `kr-valueup`, `kr-ipo`, `kr-holdings-nav`, `kr-financials`, `kr-margins`, `kr-balance-sheet`, `kr-full-lines`
- **배당:** `dividend-history`, `dividend-safety`, `ex-dividend-recovery`
- **옵션·수급:** `options`, `options/iv`, `options/unusual`, `options/gamma`, `ftd`, `etf-holders`
- **기타:** `analyst-ratings`, `news`, `wiki-pageviews`, `symbol-strategies`

## 데이터 출처

화면의 출처 문구와 API 응답의 `source` 필드로 확인했습니다. 증권사 API는 쓰지 않습니다. "추정"으로 적은 줄은 직접 근거를 찾지 못한 것입니다.

| 출처 | esi가 쓰는 곳 | 근거 | 우리 앱 대체 |
| --- | --- | --- | --- |
| 야후 파이낸스 (비공식) | 국내·미국 주가·지수·환율 일봉과 차트, 인기 종목(최대 20분 지연), 52주 신고가 계산, 미국 재무·밸류에이션·애널리스트, 배당, 버핏 지수의 추정 시세 | `005930.KS`·`KRW=X` 심볼, "Yahoo chart 요청 실패" 오류, 출처 문구 | KIS 시세, 공공데이터포털 일봉, SEC XBRL |
| SEC EDGAR | 13F(구루), Form 4·144(내부자), 8-K(경영진 교체·실적 발표 시각·구조조정), 10-K 위험 요인, XBRL 재무(ROIC·CEO 보수 등) | 출처 문구 "SEC EDGAR", "SEC XBRL 기계 계산" | 같은 곳 (무료 공식) |
| DART (금융감독원) | 국내 공시 전체, 잠정실적, 수주, 임원·주요주주, 5% 대량보유, 주주 구성, 재무 요약, 국내 공시 보드 25개 | 출처 문구 "출처 DART" | 같은 곳 (무료 공식 API) |
| 네이버 증권(에프앤가이드)·한경 컨센서스 | 국내 종목 목표가·투자의견 | 출처 문구 | 공식 무료 대체 없음. KIS 투자의견 API 확인 필요 |
| FRED (세인트루이스 연준) | 금리·장단기 금리차, 실업률·실업수당, 하이일드 스프레드, 버핏 지수 분자, 연준 유동성 | 출처 문구 "FRED T10Y3M" 등 | 같은 곳. 국내는 한국은행 ECOS |
| 뉴욕 연준 | 경기 침체 확률 모형, EFFR | 출처 문구, `fed-path` 응답 `source: effr` | 같은 곳 |
| TreasuryDirect | 미국 국채 입찰 일정·결과 | 응답 `source: treasurydirect` | 같은 곳 |
| CFTC | 선물 순포지션(COT) | 섹션 설명 | 같은 곳 |
| Alternative.me | 코인 공포·탐욕 지수 | 출처 문구 | 제외 (코인) |
| 업비트·바이낸스·OKX·CoinGecko | 코인 시세·김프·파생 | 출처 문구 | 제외 (코인) |
| Wikimedia Analytics API | 종목별 위키백과 관심도 | 출처 문구 | 같은 곳 (무료) |
| esi 자체 계산·저장 | 시그널, 백테스트, 시장 폭, 업종·테마 집계, 공통 픽, 따라 샀다면 | "esi 계산", "esi 종목 스냅샷" 문구 | 우리 서버 계산 |
| 업종 분류 (추정: KRX) | 국내 업종 랭킹 | 업종명이 한국표준산업분류 형식 | KRX 정보데이터시스템 |
| 옵션 데이터 (추정: 야후) | IV·감마 노출·특이 옵션 | 근거 없음 | 제외 |

**정리:** esi의 가격 데이터는 대부분 야후 파이낸스에 기대고 있어 지연·차단 위험이 있습니다. 공시·재무·매크로는 공식 무료 API(SEC, DART, FRED)라서 우리도 그대로 쓸 수 있습니다. 가격은 KIS로 바꾸면 더 빠르고 안정적입니다.

## 설계안 비교: 우리 설계에 없는 기능

비교 대상은 [KIS AI Trading · esi-trade 분석과 자동매매 재설계](2026-12-07-esi-trade-redesign.md)의 기능 분류표, 구루 포트폴리오 절, 종목 빠른 보기 절입니다. 그 문서에 이미 등급(핵심·변형·나중·제외)이 붙은 기능은 빼고, **어디에도 언급되지 않은 기능만** 모았습니다. 제안 등급은 같은 기준을 씁니다.

### 1. 시장·매크로 (홈 섹션)

| 기능 | esi 위치 | 제안 등급 | 이유·처리 |
| --- | --- | --- | --- |
| 연준 금리 경로 확률 | `#fed-path` | 변형 | 금리 카드에 "다음 FOMC 인하·동결·인상 확률" 한 줄. 미국 주식 보유 판단에 바로 쓰임 |
| 위험 게이지 (VIX 기간구조·하이일드·주식/채권) | `#risk-gauges` | 변형 | 시장 온도에 합쳐 점수 하나로. AI 장전 입력에도 넣음 |
| FOMC 날 시장 반응 이력 | `#fomc-reactions` | 나중 | 일정 화면의 FOMC 항목에 붙일 참고 자료 |
| 버핏 지수·CAPE·침체 신호등 | `#thermometer` 하위 | 나중 | 기존 설계는 시장 폭만 먼저 만들기로 함 |
| 연준 유동성·원자재 비율 | `fed-liquidity`, `commodity-ratios` | 나중 | 매크로 대시보드 확장 때 |
| 증시 개장 시간 | `/tools/market-hours` | 핵심 | 시세 띠·세계 증시 카드에 장 상태(열림·닫힘·시간외) 표시 |

### 2. 종목 상세 블록

| 기능 | 제안 등급 | 이유·처리 |
| --- | --- | --- |
| 뉴스 | 핵심 | 지금도 AI 입력에 7일 뉴스를 쓰므로 화면에 그대로 보여주면 됨 |
| 이 종목에 돌린 간단 전략 성적 | 핵심 | 우리 백테스트 엔진으로 보관함 전략을 이 종목에 돌린 결과. 시그널 근거와 연결 |
| 역대 최대 하락 구간, 변동성으로 본 가격 범위 | 핵심 | 시세만으로 계산. 손절선·수량 판단에 직접 쓰임 |
| 원화로 본 수익률 (미국 종목) | 핵심 | 미국 주식 보유 시 환차익 분해와 같은 계산 |
| 잠정실적·수주 공시 (국내) | 변형 (2차) | DART. 시그널 근거와 AI 장전 입력에 "최근 공시 이벤트"로 넣음 |
| 같은 업종 비교, 소속 테마, 함께 보는 종목 | 변형 | 업종·테마 데이터 재사용 |
| 팩터 성적표 | 변형 | 아래 멀티팩터 순위와 같은 계산 |
| 가격·지표 알림 | 변형 | 알림 관리(앱 알림·텔레그램)와 합침 |
| 실적 발표 후 주가 반응 | 변형 (2차) | 실적 일정 + 일봉으로 계산 |
| 직원·보수, 주주 구성 (국내) | 나중 | DART |
| PER·PBR 밴드, 적정 주가(DCF·그레이엄·PEG·역DCF) | 나중 | 재무 데이터가 쌓인 뒤 |
| 사업부·지역별 매출, 손익 흐름도 | 나중 | 시각화 비용이 큼 |
| 배당 성장·안정성·배당락 회복 | 나중 | 배당 도구와 함께 |
| SEC 공시와 새 공시 알림, Form 144, 10-K 위험 요인 변화 | 나중 | 미국 보유 종목이 늘면 |
| 애널리스트 등급 변경 (미국) | 나중 | 무료 공식 출처 없음 |
| 이 종목을 담은 ETF | 나중 | ETF 탐색기와 함께 |
| 옵션(IV·감마·스마일·미결제약정), FTD | 제외 | 옵션 거래를 하지 않고 출처가 불안정 |
| 위키백과 관심도, 커뮤니티 아이디어 | 제외 | 1인용 앱에 효용 낮음 |

### 3. 국내·미국 공시 보드 (메뉴 43개)

| 묶음 | 제안 등급 | 처리 |
| --- | --- | --- |
| 국내 위험 공시: 상장폐지·관리종목 위험, 횡령·배임, 감자, CB·유상증자 희석, 최대주주 주식담보, 조회공시·풍문 | **핵심 (새 용도)** | 화면보다 **자동매매 위험 규칙**으로 먼저 씀: 해당 공시가 최근 N일 안에 있으면 매수 후보에서 빼고, 보유 중이면 알림. 1차 후보 조건에 추가 |
| 국내 기회 공시: 잠정실적, 수주, 밸류업·자사주 소각, 자사주·최대주주 지분 | 변형 (2차) | 종목 발굴 카드 + AI 입력 |
| 국내 나머지 15개 (소송·시설투자·M&A·채무보증·사건사고·기준일·대표이사·스톡옵션·분할합병·공개매수·경영권 매각·금전대여·ADR·우선주 괴리·지주사 NAV) | 나중 | 공시 보드 한 화면에 탭으로 |
| 미국 위험 신호·증자 경고 | 나중 (미국 보유 시 먼저) | 위와 같은 위험 규칙 |
| 미국 나머지 16개 (구조조정·경영진 교체·위임장·내부자 집단 매수·매도 계획·합병 스프레드·공개매수·FDA·스핀오프·분할·자사주·배당 변경·부채 만기·가이던스·정부 계약·지수 편입 후보) | 나중 | — |

### 4. 계산·분석 도구 (메뉴 42개)

| 묶음 | 제안 등급 | 처리 |
| --- | --- | --- |
| 퀀트 순위·멀티팩터 순위 | 변형 | 종목 발굴의 정렬 기준과 AI 후보 점수로 흡수 |
| 종목 비교 | 핵심 | 차트의 "다른 종목과 비교"를 별도 화면으로도 |
| 재무 분석 약 30개 (Z·M·F 점수, ROIC, 마진 추세, 이익의 질, 순현금 등) | 변형 (2차) | 따로 30개 화면이 아니라 종목 상세의 재무 블록과 종목 발굴 조건으로 흡수 |
| 페어 트레이딩, 자산배분 백테스트 | 나중 | 전략 조합과 같은 단계 |
| 레버리지 ETF 시뮬레이터, 분배금 착시, 옵션 손익, 채권 계산기 | 제외 | 현재 투자 범위 밖 |
| 연말 양도세 플래너 | 변형 | 기존 해외 양도세 계산기와 합침 |

### 5. 시장 정보 기타 페이지

| 기능 | 제안 등급 | 처리 |
| --- | --- | --- |
| 오늘의 종목 발견 (`/discover`) | 핵심 | 신고가·RS 신규 진입·골든크로스·눌림목·갭 카드를 시그널 전 단계 "후보"로 |
| 실적 시즌 스코어보드 | 나중 | 이번 주 실적과 함께 |
| ETF 탐색기·스크리너·겹침 비교 | 나중 | — |
| 지수 편입 후보 | 나중 | — |
| 특이 옵션 거래, 코인 보유 상장사, 김치 프리미엄 | 제외 | 옵션·코인 |

### 6. 플랫폼·커뮤니티

| 기능 | 제안 등급 | 이유 |
| --- | --- | --- |
| 웹 푸시 알림 | 변형 | 앱 알림·텔레그램으로 이미 계획. 웹 클라이언트에 푸시 추가 |
| Google 로그인·내 활동 | 제외 | 1인용. 지금 인증 유지 |
| 공유 전략 갤러리, 커뮤니티, 모의투자 리그, 오를까 내릴까 | 제외 | 공개 서비스용 |
| 차트 갤러리·커뮤니티 스크립트·위젯·실제 속도 페이지 | 제외 | 공개 서비스용 (차트 설정 저장은 우리 차트에 이미 포함) |

### 구현 순서에 넣을 것 (제안)

1. **국내 위험 공시 필터** → 자동매매 위험 규칙 (피드백 v0와 같은 시기, 화면 없이)
2. **종목 상세 핵심 블록 추가**: 뉴스, 이 종목 전략 성적, 최대 하락·변동성 범위, 원화 수익률
3. **오늘의 종목 발견 + 멀티팩터 순위** → 시그널 전 단계 후보
4. **연준 금리 경로·위험 게이지** → 시장 온도와 AI 입력
5. 2차: 잠정실적·수주·재무 블록, 구루 포트폴리오
