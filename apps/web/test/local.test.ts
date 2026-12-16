import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { localSources } from "../src/lib/local";

// ZIP fixture with a single known CRC ("123456789" is the CRC-32 check vector).
function archive(path: string, method = 8, declared = 9, crc = 0xcbf43926) {
  const name = Buffer.from(path);
  const plain = Buffer.from("123456789");
  const payload = method === 8 ? deflateRawSync(plain) : plain;
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(method, 8);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt32LE(declared, 22);
  header.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  header.copy(central, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(header.length + name.length + payload.length, 16);
  return new File([Buffer.concat([header, name, payload, central, name, end])], "demo.zip");
}
const zip = (file: File) => localSources({ kind: "zip", files: [file] });

test("local ZIP checks CRC and declared length for stored and deflated members", async () => {
  for (const method of [0, 8]) {
    const sources = await zip(archive("demo/src/main.ts", method));
    assert.deepEqual(sources.paths, ["src/main.ts"]);
    assert.deepEqual(await sources.read("src/main.ts"), { status: "read", text: "123456789" });
    assert.equal((await sources.read("package.json")).status, "missing");
    for (const file of [archive("demo.ts", method, 1), archive("demo.ts", method, 9, 0)]) {
      assert.equal((await (await zip(file)).read("demo.ts")).status, "unavailable");
    }
  }
});

test("local archive rejects ambiguous paths and bombs and distinguishes unsupported methods", async () => {
  for (const path of ["../x", "/root", "a/../x", "C:/project", "demo\\path", "a//b"]) {
    await assert.rejects(zip(archive(path)));
  }
  await assert.rejects(zip(archive("demo.ts", 8, 129 * 1024 * 1024)));
  await assert.rejects(zip(new File(["invalid"], "demo.zip")));
  const result = await (await zip(archive("demo.ts", 99))).read("demo.ts");
  assert.deepEqual(result, { status: "unavailable", reason: { key: "localUnsupported" } });
});

test("folder paths preserve subdirectories and reject duplicates", async () => {
  const file = Object.assign(new File(["demo"], "a.ts"), { webkitRelativePath: "demo/src/a.ts" });
  const files = await localSources({ kind: "folder", files: [file] });
  assert.deepEqual(files.paths, ["src/a.ts"]);
  await assert.rejects(localSources({ kind: "folder", files: [file, file] }));
});

test("ZIP preserves hidden configuration roots and reports unsupported entries", async () => {
  const files = await zip(archive(".github/workflows/check.yml", 99));
  assert.deepEqual(files.unsupported, [".github/workflows/check.yml"]);
});

test("folder reads return only the bounded binary header even for invalid UTF-8", async () => {
  const bytes = new Uint8Array(6000).fill(255);
  const file = Object.assign(new File([bytes], "demo.bin"), { webkitRelativePath:"demo/demo.bin" });
  const files = await localSources({kind:"folder",files:[file]});
  const result = await files.read("demo.bin");
  assert.equal(result.status,"read");
  assert.equal(result.header?.length,4096);
  assert.equal(result.text,"");
});
