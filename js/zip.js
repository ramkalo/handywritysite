// A minimal zip writer. Files are stored uncompressed, which every unzipper reads.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function header(size, fields) {
  const view = new DataView(new ArrayBuffer(size));
  for (const [offset, bytes, value] of fields) {
    if (bytes === 4) view.setUint32(offset, value, true);
    else view.setUint16(offset, value, true);
  }
  return new Uint8Array(view.buffer);
}

/** @param {{ name: string, data: string | Uint8Array }[]} files */
export function zip(files, date = new Date()) {
  const encoder = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    // Shared by both headers: version, UTF-8 names, stored, time, date, crc, sizes, name length.
    const common = (at) => [
      [at, 2, 20],
      [at + 2, 2, 0x0800],
      [at + 6, 2, time],
      [at + 8, 2, day],
      [at + 10, 4, crc],
      [at + 14, 4, data.length],
      [at + 18, 4, data.length],
      [at + 22, 2, name.length],
    ];
    const crc = crc32(data);
    parts.push(header(30, [[0, 4, 0x04034b50], ...common(4)]), name, data);
    directory.push(header(46, [[0, 4, 0x02014b50], [4, 2, 20], ...common(6), [42, 4, offset]]), name);
    offset += 30 + name.length + data.length;
  }
  const directorySize = directory.reduce((sum, p) => sum + p.length, 0);
  const end = header(22, [
    [0, 4, 0x06054b50],
    [8, 2, files.length],
    [10, 2, files.length],
    [12, 4, directorySize],
    [16, 4, offset],
  ]);
  const out = new Uint8Array(offset + directorySize + 22);
  let at = 0;
  for (const p of [...parts, ...directory, end]) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
