import { notices } from "../../scripts/notices.mjs";
import { build } from "esbuild";
const { metafile } = await build({
  metafile: true,
  entryPoints: ["src/background.mjs", "src/content.mjs"],
  outdir: "extension/generated", bundle: true, minify: true, platform: "browser", target: "chrome110",
});
notices("apps/browser-extension/extension/generated/THIRD_PARTY_NOTICES.txt", metafile, process.cwd());
