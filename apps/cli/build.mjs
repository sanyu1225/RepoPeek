import { notices } from "../../scripts/notices.mjs";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { metafile } = await build({
  metafile: true,
  absWorkingDir: fileURLToPath(new URL("../../", import.meta.url)),
  entryPoints: ["apps/cli/main.ts"],
  platform: "node",
  mainFields: ["module", "main"],
  target: "node20",
  format: "cjs",
  bundle: true,
  outfile: "apps/cli/dist/repopeek.cjs",
  banner: { js: `#!/usr/bin/env node\n/*!\n${readFileSync(new URL("../../LICENSE", import.meta.url), "utf8")}*/` },
});
notices("apps/cli/dist/THIRD_PARTY_NOTICES.txt", metafile);
