// Render the three static social cards locally with Chrome and system fonts.
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const icon = await readFile(new URL("../apps/web/public/repopeek-icon.svg", import.meta.url), "base64");
const browser = await puppeteer.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630 });
  for (const [locale, first, second, label] of [
    ["en", "Scan before", "you clone.", "Repository scanner"],
    ["zh-TW", "Clone 前", "先掃描專案", "GitHub 專案安全掃描"],
    ["zh-CN", "克隆前", "先扫描仓库", "GitHub 仓库安全扫描"],
  ]) {
    await page.setContent(`<!doctype html><html lang="${locale}"><meta charset="utf-8">
      <style>
        body { margin:0; background:#102a22; font-family:Arial,"PingFang TC","PingFang SC",sans-serif; color:#f4faf6; }
        main { position:absolute; inset:0; background:radial-gradient(circle at 79% 46%,#235e4b,transparent 49%); }
        section { position:absolute; inset:0 0 0 495px; background-image:linear-gradient(#81deb913 1px,transparent 1px),linear-gradient(90deg,#81deb913 1px,transparent 1px); background-size:40px 40px; mask-image:linear-gradient(90deg,transparent,black 35%); }
        header,footer { display:flex; position:absolute; align-items:center; left:78px; gap:15px; }
        header { top:62px; font-size:48px; font-weight:700; letter-spacing:-3px; }
        h1 { position:absolute; margin:0; left:78px; top:198px; font-size:94px; line-height:1.1; letter-spacing:-3px; }
        h1:lang(en) { letter-spacing:-5px; }
        span { color:#8ce9bf; }
        footer { bottom:76px; font-size:30px; color:#c4e3d6; }
        footer:before { content:""; height:3px; width:42px; background:#81deb9; }
        article { position:absolute; right:74px; top:139px; width:456px; border:2px solid #639a84; border-radius:23px; background:#132f27; transform:rotate(-5deg); box-shadow:0 30px 65px #03161055; }
        aside { padding:24px 28px; font:23px monospace; border-bottom:1px solid #416755; color:#a9c8bb; }
        pre { font:24px/1.83 monospace; margin:24px 28px 30px; color:#81a598; }
        b { color:#93ecc1; }
        svg { position:absolute; right:85px; top:255px; filter:drop-shadow(0 14px 12px #04181177); }
      </style>
      <main><section></section><header><img width="68" height="68" src="data:image/svg+xml;base64,${icon}">RepoPeek</header>
      <h1>${first}<br><span>${second}</span></h1><footer>${label}</footer>
      <article><aside>package.json</aside><pre>{
  "scripts": {
    <b>"postinstall"</b>: "..."
  }
}</pre></article>
      <svg width="264" height="270" viewBox="0 0 264 270" fill="none" stroke="#9bf0cb" stroke-linecap="round" stroke-linejoin="round">
        <path d="M174 177L244 247" stroke-width="30"/>
        <circle cx="108" cy="108" r="94" fill="#174738" stroke-width="15"/>
        <path d="M87 81L58 108L87 135M129 81L158 108L129 135" stroke-width="13"/>
      </svg></main></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: "apps/web/public/share/" + locale + ".png" });
  }
} finally { await browser.close(); }
