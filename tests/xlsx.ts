// Tests only: the files of an .xlsx by name, read through the zip's central directory
import * as zlib from "node:zlib";

export function unzip(buf: Buffer) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const files = new Map<string, string>();
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const [crc, size, nameLen, extra, comment, at] = [buf.readUInt32LE(p + 16), buf.readUInt32LE(p + 20), buf.readUInt16LE(p + 28), buf.readUInt16LE(p + 30), buf.readUInt16LE(p + 32), buf.readUInt32LE(p + 42)];
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const data = zlib.inflateRawSync(buf.subarray(start, start + size));
    if (zlib.crc32(data) !== crc) throw new Error(`${name}: CRC mismatch`);
    files.set(name, data.toString("utf8"));
    p += 46 + nameLen + extra + comment;
  }
  return files;
}
