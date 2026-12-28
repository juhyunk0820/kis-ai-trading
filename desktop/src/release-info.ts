export type ReleaseNotice = {
  version: string; date: string; title: string; changes: string[];
  tags?: string[]; summary?: string; changeTags?: string[];
};
export type ReleaseInfo = { version: string; notices: ReleaseNotice[] };

function versionParts(version: string) {
  if (typeof version === "string" && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    const parts = version.split(".").map(Number);
    if (parts.every(Number.isSafeInteger)) return parts;
  }
  throw new Error("버전 형식을 확인할 수 없습니다.");
}

export function compareVersions(a: string, b: string) {
  const left = versionParts(a), right = versionParts(b);
  return Math.sign(left[0] - right[0] || left[1] - right[1] || left[2] - right[2]);
}

export function releaseKind(version: string) {
  const [, minor, patch] = versionParts(version);
  return patch ? "Patch · 오류 수정" : minor ? "Minor · 기능 추가" : "Major · 주요 변경";
}

type WindowsAsset = {name?: string; state?: string; size?: number; digest?: string; browser_download_url?: string};
type WindowsRelease = {tag_name?: string; body?: string; draft?: boolean; prerelease?: boolean; assets?: WindowsAsset[]};

export function windowsOffer(info: WindowsRelease, installed: string) {
  const target = typeof info?.body === "string" && /^v(\d+\.\d+\.\d+) main ([a-f0-9]{40}) /.exec(info.body);
  const assets = Array.isArray(info?.assets) ? info.assets.filter(a => a?.name === "TradingDesk-Windows-x64.zip") : [];
  const file = assets[0];
  if (!target || info.tag_name !== "desktop-latest" || info.draft !== false || info.prerelease !== false ||
      assets.length !== 1 || file.state !== "uploaded" || !/^sha256:[a-f0-9]{64}$/.test(file.digest ?? "") ||
      !Number.isSafeInteger(file.size) || !file.size || file.size < 0 || file.size > 256 * 1024 * 1024 ||
      file.browser_download_url !== "https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip") {
    throw new Error("Windows 배포 정보를 확인할 수 없습니다.");
  }
  return compareVersions(target[1], installed) > 0 ? { version: target[1], commit: target[2] } : null;
}

/** Server metadata is only for reading. An older server must not hide the installed release. */
export function releaseHistory(installed: ReleaseInfo, server?: ReleaseInfo) {
  const notices = new Map(installed.notices.map(n => [n.version, n]));
  let serverVersion: string | null = null;
  if (server) {
    try {
      versionParts(server.version);
      serverVersion = server.version;
    } catch { /* A legacy server can omit version information. */ }
  }
  if (serverVersion && Array.isArray(server?.notices)) {
    for (const entry of server.notices) {
      if (!entry || notices.has(entry.version) || typeof entry.date !== "string" ||
          typeof entry.title !== "string" || !Array.isArray(entry.changes) ||
          !entry.changes.every(line => typeof line === "string") ||
          (entry.summary !== undefined && typeof entry.summary !== "string") ||
          [entry.tags,entry.changeTags].some(tags=>tags!==undefined &&
            (!Array.isArray(tags)||tags.some(tag=>typeof tag!=="string")))) continue;
      try {
        if (compareVersions(entry.version, serverVersion) <= 0) notices.set(entry.version, entry);
      } catch { /* Ignore malformed metadata without losing the bundled notices. */ }
    }
  }
  return { serverVersion, notices: [...notices.values()].sort((a, b) => compareVersions(b.version, a.version)) };
}
