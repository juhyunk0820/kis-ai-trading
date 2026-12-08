// Windows 앱 아이콘을 PNG로 굽는다: node scripts/icons.mjs (Chromium과 playwright가 있는 곳에서).
// 이유: react-native-windows 0.83은 SVG data URL을 그릴 때 표면을 비우지 않아(UriImageManager.cpp SvgDataImageHandler에
// Clear 없음) 투명한 부분에 GPU 메모리에 남은 다른 화면 글자가 비친다. PNG는 ImageComponentView가 먼저 투명하게 비우고 그린다.
// 배경을 꽉 채운 SVG(예: 자산 도넛, 예비 차트)는 괜찮다. 아이콘은 여기서 굽고 src/icons.ts를 다시 만든다.
import {writeFileSync} from "node:fs";
import {createRequire} from "node:module";
const {chromium}=createRequire(import.meta.url)("playwright");

const scale=3;
// AX 캐릭터: web/index.html #axFab과 같은 그림.
const bot=`<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="3 1 42 45"><path d="M24 10V5.5" stroke="#9fd9cb" stroke-width="2" stroke-linecap="round"/><circle cx="24" cy="4.6" r="2.6" fill="#f3c977"/><rect x="5.5" y="19" width="5" height="9" rx="2.5" fill="#77e5cc"/><rect x="37.5" y="19" width="5" height="9" rx="2.5" fill="#77e5cc"/><path d="M16 45c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5z" fill="#77e5cc"/><path d="M20.2 43.2l2.6-2.4 2.1 1.4 3-3" fill="none" stroke="#0f1b2d" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="10" width="30" height="27" rx="12" fill="#e4f7f1"/><rect x="12.5" y="15" width="23" height="14" rx="7" fill="#0f1b2d"/><g fill="#77e5cc"><ellipse cx="19.5" cy="21.2" rx="2.3" ry="2.9"/><ellipse cx="28.5" cy="21.2" rx="2.3" ry="2.9"/></g><path d="M21.2 25.3q2.8 2 5.6 0" fill="none" stroke="#77e5cc" stroke-width="1.5" stroke-linecap="round"/><circle cx="14.6" cy="32.2" r="1.7" fill="#f2a3ad" opacity=".8"/><circle cx="33.4" cy="32.2" r="1.7" fill="#f2a3ad" opacity=".8"/></svg>`;
// 대화 보내기 버튼의 종이비행기.
const plane=(stroke)=>`<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 9.6 21 3l-6.2 18-4.1-7.7L3 9.6ZM10.7 13.3 21 3"/></svg>`;
const icons={axBot:[bot,44],planeEnabled:[plane("#103d34"),22],planeDisabled:[plane("#b2c2cf"),22]};

const browser=await chromium.launch();
const page=await browser.newPage({deviceScaleFactor:scale});
const out=[];
for(const [name,[svg,size]] of Object.entries(icons)){
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  const png=await page.locator("svg").screenshot({omitBackground:true});
  out.push(`export const ${name}={uri:"data:image/png;base64,${png.toString("base64")}",width:${size},height:${size},scale:${scale}};`);
}
await browser.close();
writeFileSync(new URL("../src/icons.ts",import.meta.url),
  "// node scripts/icons.mjs가 만든 파일. 손으로 고치지 말 것. SVG를 PNG로 구운 이유는 그 스크립트 머리말에 있다.\n"+out.join("\n")+"\n");
