import { build } from "esbuild";
await build({
  entryPoints: ["src/background.mjs", "src/content.mjs"],
  outdir: "extension/generated", bundle: true, minify: true, platform: "browser", target: "chrome110",
});
