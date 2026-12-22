import fs from 'node:fs';

/** Reads from a TrueType file only what the tests ask about. */
export function readFont(file: string) {
  const data = fs.readFileSync(file);
  const tables = new Map<string, number>();
  for (let i = 0; i < data.readUInt16BE(4); i += 1) {
    const record = 12 + i * 16;
    tables.set(data.toString('latin1', record, record + 4), data.readUInt32BE(record + 8));
  }
  const table = (tag: string) => {
    const offset = tables.get(tag);
    if (offset === undefined) throw new Error(`no ${tag} table`);
    return offset;
  };
  const glyph = glyphs(data, table('cmap'));
  const unitsPerEm = data.readUInt16BE(table('head') + 18);
  const widths = data.readUInt16BE(table('hhea') + 34);
  const advance = (id: number) =>
    data.readUInt16BE(table('hmtx') + 4 * Math.min(id, widths - 1)) / unitsPerEm;
  return {
    postScriptName: postScriptName(data, table('name')),
    hasGlyph: (character: string) => glyph(character) !== 0,
    /** Width of a text on one line at this size, without kerning. */
    widthOf: (text: string, size: number, tracking = 0) =>
      [...text].reduce((sum, character) => sum + advance(glyph(character)) * size + tracking, 0),
    features: features(data, table('GSUB')),
  };
}

function postScriptName(data: Buffer, name: number): string {
  const strings = name + data.readUInt16BE(name + 4);
  for (let i = 0; i < data.readUInt16BE(name + 2); i += 1) {
    const record = name + 6 + i * 12;
    if (data.readUInt16BE(record) !== 3 || data.readUInt16BE(record + 6) !== 6) continue;
    const start = strings + data.readUInt16BE(record + 10);
    const text = Buffer.from(data.subarray(start, start + data.readUInt16BE(record + 8)));
    return text.swap16().toString('utf16le');
  }
  throw new Error('no PostScript name');
}

/** Character map, format 4 (all of the Basic Multilingual Plane). 0: the font does not have it. */
function glyphs(data: Buffer, cmap: number): (character: string) => number {
  let map = 0;
  for (let i = 0; i < data.readUInt16BE(cmap + 2); i += 1) {
    const offset = cmap + data.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (data.readUInt16BE(offset) === 4) map = offset;
  }
  if (map === 0) throw new Error('no format 4 character map');
  const bytes = data.readUInt16BE(map + 6);
  const [ends, starts, deltas, ranges] = [14, 16 + bytes, 16 + 2 * bytes, 16 + 3 * bytes].map(
    (offset) => map + offset,
  ) as [number, number, number, number];
  return (character) => {
    const code = character.codePointAt(0) ?? 0;
    for (let i = 0; i < bytes; i += 2) {
      if (code > data.readUInt16BE(ends + i)) continue;
      const start = data.readUInt16BE(starts + i);
      if (code < start) return 0;
      const range = data.readUInt16BE(ranges + i);
      const glyph = range === 0 ? code : data.readUInt16BE(ranges + i + range + 2 * (code - start));
      return glyph === 0 ? 0 : (glyph + data.readUInt16BE(deltas + i)) % 65_536;
    }
    return 0;
  };
}

function features(data: Buffer, gsub: number): Set<string> {
  const list = gsub + data.readUInt16BE(gsub + 6);
  const count = data.readUInt16BE(list);
  return new Set(
    Array.from({ length: count }, (_, i) =>
      data.toString('latin1', list + 2 + i * 6, list + 6 + i * 6),
    ),
  );
}
