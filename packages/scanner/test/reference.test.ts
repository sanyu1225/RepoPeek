import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDependencies } from "../src/dependencies";
import { findingPriority } from "../src/index";
import { indicatorFindings } from "../src/indicators";
import { binaryFormat } from "../src/binary";

// Independently transcribed incident metadata. No package code or live requests.
test("published interview package versions match the expected source, adjacent controls stay quiet", async () => {
  for (const [name, version, id] of [
    ["redux-ace","1.0.3","MAL-2025-31949"],
    ["rtk-logger","1.11.5","MAL-2025-42073"],
    ["animatecss-tailwind-adapter","2.0.6","MAL-2026-17665"],
    ["animatecss-tailwind-bridge","2.0.6","MAL-2026-17666"],
    ["tailwind-animatecss-uniform","2.0.7","MAL-2026-17667"],
  ]) {
    for (const exact of [true,false]) {
      const text = JSON.stringify({dependencies:{[name]:exact ? version : "0.0.0-fixture"}});
      const report = await analyzeDependencies({status:"read",text}, async()=>({status:"missing"}), async()=>assert.fail("offline"));
      assert.deepEqual(report.findings.map(f=>[f.advisory?.id,findingPriority(f)]), exact ? [[id,"high"]] : []);
    }
  }
});

test("Socket incident indicators require an exact host and retain publication evidence", () => {
  for (const host of ["apachelicense.vercel[.]app","ngrok-free.vercel[.]app","logkit.onrender[.]com","logkit-tau.vercel[.]app","66.45.225[.]94"]) {
    const url = "https://" + host.replace("[.]",".");
    const match = indicatorFindings("fixture.py",url);
    assert.equal(match.length,1);
    assert.match(match[0].advisory!.id,/Socket/);
    assert.equal(findingPriority(match[0]),"review");
    assert.deepEqual(indicatorFindings("fixture.py",url+".invalid"),[]);
  }
});

test("binary signatures tolerate truncated and out-of-bounds headers", () => {
  const pe = Buffer.alloc(68);
  pe.write("MZ");
  pe.writeUInt32LE(64,60);
  pe.write("PE",64);
  assert.equal(binaryFormat(pe),"PE");
  pe.writeUInt32LE(0xffffffff,60);
  assert.equal(binaryFormat(pe),undefined);
  for (const [hex,label] of [
    ["7f454c460201","ELF"],["feedfacf","Mach-O"],["cafebabe00000002","Mach-O universal"],
    ["cafebabe0000003d","Java class"],["0061736d01000000","WebAssembly"],["504b0304","ZIP"],
    ["78617221","XAR"],["d0cf11e0a1b11ae1","OLE"],["213c617263683e0a","ar"],
  ]) assert.equal(binaryFormat(Buffer.from(hex,"hex")),label);
  assert.equal(binaryFormat(new Uint8Array(3)),undefined);
});
