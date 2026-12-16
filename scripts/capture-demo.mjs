// Run after the web export. Intercept all requests and use only the built-in sample.
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
const frames = await mkdtemp(join(tmpdir(), "repopeek-demo-"));
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 810 });
  await page.emulateMediaFeatures([{name:"prefers-color-scheme", value:"light"}]);
  await page.setRequestInterception(true);
  page.on("request", async req => {
    const url = new URL(req.url());
    if (url.origin !== "https://demo.invalid") return req.abort();
    const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    try {
      const body = await readFile(new URL("../apps/web/out/" + path, import.meta.url));
      const mime = {js:"text/javascript",css:"text/css",html:"text/html",svg:"image/svg+xml"};
      return req.respond({body,contentType:mime[path.split(".").pop()] ?? "text/plain"});
    } catch { return req.respond({status:404}); }
  });
  await page.goto("https://demo.invalid/?lang=en",{waitUntil:"networkidle0"});
  await page.screenshot({path:"docs/media/home.png"});
  const button = ".scan-form-foot button";
  for (let i = 0; i < 64; i++) {
    if (i === 10) await page.focus(button);
    if (i === 17) {
      await page.click(button);
      await page.waitForSelector(".scan-report:not(.scan-preview)");
    }
    await page.evaluate(frame => {
      for (const animation of document.getAnimations()) {
        if (!animation.animationName?.startsWith("inspect-")) continue;
        animation.pause();
        animation.currentTime = frame * 100;
      }
      const progress = Math.min(1, Math.max(0,(frame-20)/15));
      const top = document.querySelector(".scan-report").getBoundingClientRect().top + scrollY;
      scrollTo(0, (top-32)*(1-Math.cos(Math.PI*progress))/2);
    },i);
    await page.screenshot({path:join(frames,i+".png")});
  }
  execFileSync("ffmpeg",["-loglevel","error","-y","-framerate","10","-i",join(frames,"%d.png"),
    "-filter_complex","scale=900:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer",
    "-loop","0","docs/media/demo.gif"]);
} finally {
  await browser.close();
  await rm(frames,{recursive:true,force:true});
}
