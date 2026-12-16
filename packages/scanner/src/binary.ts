// Bounded header recognition only. Never load modules or unpack payloads.
export const binaryPath = /\.(exe|dll|dylib|so|pyd|node|msi|dmg|pkg|appimage|scr|jar|whl|wasm|bin|elf|class|deb|apk|zip)$/i;
export const headerLimit = 4096;

export function binaryFormat(header: Uint8Array) {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (header.length < 4) return;
  const magic = view.getUint32(0);
  if (view.getUint16(0) === 0x4d5a && header.length >= 64) {
    const pe = view.getUint32(60, true);
    if (pe >= 64 && pe <= header.length - 4 && view.getUint32(pe) === 0x50450000) return "PE";
  }
  if (magic === 0x7f454c46 && [1,2].includes(header[4]) && [1,2].includes(header[5])) return "ELF";
  if ([0xfeedface,0xfeedfacf,0xcefaedfe,0xcffaedfe].includes(magic)) return "Mach-O";
  if (magic === 0xcafebabe && header.length >= 8) {
    // Java classes and universal Mach-O share the first four bytes.
    if (view.getUint16(6) >= 45) return "Java class";
    if (view.getUint32(4) > 0 && view.getUint32(4) <= 32) return "Mach-O universal";
  }
  if (magic === 0x0061736d && header.length >= 8 && view.getUint32(4,true) === 1) return "WebAssembly";
  if ([0x504b0304,0x504b0506].includes(magic)) return "ZIP";
  if (magic === 0x78617221) return "XAR";
  if (magic === 0xd0cf11e0 && header.length >= 8 && view.getUint32(4) === 0xa1b11ae1) return "OLE";
  if (magic === 0x213c6172 && header.length >= 8 && view.getUint32(4) === 0x63683e0a) return "ar";
}
