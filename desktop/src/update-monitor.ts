// Only this pinned GitHub asset may be opened for manual recovery.
export const manualUpdateUrl = "https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip";

const failures = new Map<number, string>([
  [10, "배포 정보가 변경됐거나 확인되지 않았습니다. 다시 확인을 눌러 최신 버전을 조회하세요."],
  [11, "업데이트 서버와의 연결이 끊겼거나 응답이 늦습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요."],
  [12, "설치 파일의 무결성 또는 구성 확인에 실패했습니다. 받은 파일을 실행하지 말고 최신 버전을 다시 확인하세요."],
  [13, "설치 폴더에 다른 파일이나 링크가 있습니다. 기존 폴더를 보존하고 새 빈 폴더에 공식 ZIP을 풀어 주세요."],
  [14, "거래 앱을 종료할 수 없습니다. 앱 창을 하나만 남기고 열린 대화상자를 닫아 주세요."],
  [15, "앱 파일을 교체할 수 없습니다. 폴더의 쓰기 권한과 다른 프로그램의 파일 사용 여부를 확인하세요."],
  [16, "새 버전을 시작하지 못해 기존 버전으로 복원했습니다. 설치된 버전을 확인하세요."],
  [17, "기존 버전을 복원하지 못했습니다. 백업 폴더를 보존하고 새 빈 폴더에 공식 ZIP을 풀어 주세요."],
  [18, "업데이트 도구를 시작하지 못했습니다. 공식 ZIP을 새 빈 폴더에 풀어 실행하세요."],
  [19, "WebView2가 앱 파일을 사용 중입니다. 거래 앱을 종료한 뒤 잠시 기다렸다가 다시 실행하세요."],
  [20, "설치할 버전이 현재 버전보다 높지 않거나 버전 정보가 잘못됐습니다. 최신 버전을 다시 확인하세요."],
  [21, "이미 다른 창에서 업데이트를 진행하고 있습니다. 완료된 뒤 설치 버전을 다시 확인하세요."],
]);

export function needsManualUpdate(code: number) {
  return code === 13 || code === 17 || code === 18;
}

export function launchOrResume(helper: {isRunning(): boolean; launch(version: string, commit: string): boolean},
  version: string, commit: string) {
  return helper.isRunning() || helper.launch(version, commit);
}

export function updateFailure(code: number) {
  const message = failures.get(code);
  return message ? `${message} (코드 ${code})`
    : "업데이트 결과를 확인할 수 없습니다. 앱의 설치 버전과 실행 중인 설치 창을 확인한 뒤 다시 시도하세요.";
}

// A running helper reports null. Only an actual app restart establishes success.
export function watchUpdate(
  status: () => number | null,
  onWait: () => void,
  onExit: (code: number) => void,
) {
  const started = Date.now();
  let reminded = false;
  const timer = setInterval(() => {
    const code = status();
    if (code !== null) {
      clearInterval(timer);
      onExit(code);
    } else if (!reminded && Date.now() - started >= 180_000) {
      reminded = true;
      onWait();
    }
  }, 1000);
  return () => clearInterval(timer);
}
