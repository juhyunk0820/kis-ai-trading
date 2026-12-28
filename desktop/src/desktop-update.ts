import { TurboModuleRegistry, type TurboModule } from "react-native";
import installed from "../../web/releases.json";
import { compareVersions, windowsOffer } from "./release-info";
import { launchOrResume } from "./update-monitor";

interface Updater extends TurboModule {
  launch(version: string, commit: string): boolean;
  isRunning(): boolean;
  exitCode(): number;
}

export function updateStatus(): number | null {
  try {
    const helper = TurboModuleRegistry.get<Updater>("TradingDeskUpdater");
    if (helper?.isRunning()) return null;
    return helper?.exitCode() ?? -1;
  } catch {
    return -1;
  }
}

export async function checkUpdate() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch("https://api.github.com/repos/juhyunk0820/kis-ai-trading/releases/tags/desktop-latest", {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "KIS-AI-Trading/" + installed.version, "Cache-Control": "no-cache" },
      credentials: "omit", signal: controller.signal
    });
    if (!response.ok) throw new Error("Windows 배포 조회 실패");
    return windowsOffer(await response.json(), installed.version);
  } finally {
    clearTimeout(timeout);
  }
}

// Only pass an expected identity. The packaged helper fetches and verifies the release independently.
export async function startUpdate({version, commit}: {version: string; commit: string}) {
  const helper = TurboModuleRegistry.get<Updater>("TradingDeskUpdater");
  if (compareVersions(version, installed.version) <= 0 || !/^[a-f0-9]{40}$/.test(commit) ||
      !helper || !launchOrResume(helper, version, commit)) {
    throw new Error("Windows 업데이트 실행 실패");
  }
}
