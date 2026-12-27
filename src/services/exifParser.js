const ORIENTATION_LABELS = {
  1: 'Horizontal (normal)',
  2: 'Mirror horizontal',
  3: 'Rotate 180',
  4: 'Mirror vertical',
  5: 'Mirror horizontal & rotate 270 CW',
  6: 'Rotate 90 CW',
  7: 'Mirror horizontal & rotate 90 CW',
  8: 'Rotate 270 CW',
};

const IFD0_TAGS = {
  0x010e: { label: 'Description', sensitive: false },
  0x010f: { label: 'Camera Make', sensitive: false },
  0x0110: { label: 'Camera Model', sensitive: false },
  0x0112: { label: 'Orientation', sensitive: false, format: (v) => ORIENTATION_LABELS[v] || String(v) },
  0x0131: { label: 'Software', sensitive: false },
  0x0132: { label: 'Modified Date', sensitive: false },
  0x013b: { label: 'Artist', sensitive: true },
  0x8298: { label: 'Copyright', sensitive: false },
};

const EXIF_TAGS = {
  0x829a: {
    label: 'Shutter Speed',
    sensitive: false,
    format: (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
      if (v >= 1) return `${Number(v.toFixed(2))} s`;
      return `1/${Math.round(1 / v)} s`;
    },
  },
  0x829d: {
    label: 'Aperture',
    sensitive: false,
    format: (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? `f/${Number(v.toFixed(1))}` : null),
  },
  0x8827: { label: 'ISO', sensitive: false },
  0x9003: { label: 'Capture Date', sensitive: false },
  0x9004: { label: 'Digitized Date', sensitive: false },
  0x920a: {
    label: 'Focal Length',
    sensitive: false,
    format: (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? `${Number(v.toFixed(1))} mm` : null),
  },
  0x9286: { label: 'Comment', sensitive: false },
  0xa430: { label: 'Camera Owner', sensitive: true },
  0xa431: { label: 'Serial Number', sensitive: true },
  0xa433: { label: 'Lens Make', sensitive: false },
  0xa434: { label: 'Lens Model', sensitive: false },
};

const TYPE_SIZES = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

function sanitizeValue(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw)
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

function createReader(buf, tiffStart, littleEndian) {
  const readU16 = (rel) => {
    const pos = tiffStart + rel;
    if (pos < 0 || pos + 2 > buf.length) return null;
    return littleEndian ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos);
  };
  const readU32 = (rel) => {
    const pos = tiffStart + rel;
    if (pos < 0 || pos + 4 > buf.length) return null;
    return littleEndian ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos);
  };
  const readI32 = (rel) => {
    const pos = tiffStart + rel;
    if (pos < 0 || pos + 4 > buf.length) return null;
    return littleEndian ? buf.readInt32LE(pos) : buf.readInt32BE(pos);
  };
  const readSlice = (rel, len) => {
    const pos = tiffStart + rel;
    if (pos < 0 || len < 0 || pos + len > buf.length) return null;
    return buf.subarray(pos, pos + len);
  };
  return { readU16, readU32, readI32, readSlice };
}

function readTagValue(reader, type, count, valueFieldRel) {
  const unitSize = TYPE_SIZES[type];
  if (!unitSize || count <= 0 || count > 4096) return null;

  const byteLen = unitSize * count;
  const dataRel = byteLen <= 4 ? valueFieldRel : reader.readU32(valueFieldRel);
  if (dataRel === null) return null;

  if (type === 2) {
    const slice = reader.readSlice(dataRel, byteLen);
    if (!slice) return null;
    return sanitizeValue(slice.toString('utf8'));
  }

  if (type === 7) {
    const slice = reader.readSlice(dataRel, byteLen);
    if (!slice) return null;
    // Strip Exif UserComment 8-byte encoding prefix when readable ASCII.
    let body = slice;
    if (slice.length > 8) {
      const prefix = slice.subarray(0, 8).toString('ascii');
      if (prefix.startsWith('ASCII')) {
        body = slice.subarray(8);
      } else if (prefix.startsWith('UNICODE')) {
        return null;
      }
    }
    const text = sanitizeValue(body.toString('utf8'));
    return /^[\x20-\x7e]+$/.test(text) ? text : null;
  }

  if (type === 3) {
    if (count === 1) return reader.readU16(dataRel);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const v = reader.readU16(dataRel + i * 2);
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }

  if (type === 4) {
    if (count === 1) return reader.readU32(dataRel);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const v = reader.readU32(dataRel + i * 4);
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }

  if (type === 5 || type === 10) {
    const readNum = type === 5 ? reader.readU32 : reader.readI32;
    const vals = [];
    for (let i = 0; i < count; i += 1) {
      const num = readNum(dataRel + i * 8);
      const den = readNum(dataRel + i * 8 + 4);
      if (num === null || den === null || den === 0) return null;
      vals.push(num / den);
    }
    return count === 1 ? vals[0] : vals;
  }

  return null;
}

function readIfdEntries(reader, ifdRel) {
  if (ifdRel === null || ifdRel <= 0) return [];
  const count = reader.readU16(ifdRel);
  if (count === null || count <= 0 || count > 512) return [];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const entryRel = ifdRel + 2 + i * 12;
    const tag = reader.readU16(entryRel);
    const type = reader.readU16(entryRel + 2);
    const valCount = reader.readU32(entryRel + 4);
    if (tag === null || type === null || valCount === null) break;
    out.push({ tag, type, count: valCount, valueFieldRel: entryRel + 8 });
  }
  return out;
}

function dmsToDecimal(arr, ref) {
  if (!Array.isArray(arr) || arr.length < 3) return null;
  const [deg, min, sec] = arr;
  if (![deg, min, sec].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  let dec = Math.abs(deg) + Math.abs(min) / 60 + Math.abs(sec) / 3600;
  const upperRef = String(ref || '').trim().toUpperCase();
  if (upperRef === 'S' || upperRef === 'W') {
    dec = -dec;
  }
  return dec;
}

function parseExifBuffer(buf, addEntry) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    return { hasGps: false };
  }

  let tiffStart = 0;
  if (buf.length >= 14 && buf.subarray(0, 6).toString('ascii') === 'Exif\0\0') {
    tiffStart = 6;
  }

  const order = buf.subarray(tiffStart, tiffStart + 2).toString('ascii');
  if (order !== 'II' && order !== 'MM') {
    return { hasGps: false };
  }
  const littleEndian = order === 'II';
  const reader = createReader(buf, tiffStart, littleEndian);
  const magic = reader.readU16(2);
  if (magic !== 0x002a) {
    return { hasGps: false };
  }

  const ifd0Offset = reader.readU32(4);
  const ifd0 = readIfdEntries(reader, ifd0Offset);
  let exifIfdOffset = null;
  let gpsIfdOffset = null;

  for (const item of ifd0) {
    if (item.tag === 0x8769) {
      exifIfdOffset = reader.readU32(item.valueFieldRel);
      continue;
    }
    if (item.tag === 0x8825) {
      gpsIfdOffset = reader.readU32(item.valueFieldRel);
      continue;
    }
    const spec = IFD0_TAGS[item.tag];
    if (!spec) continue;
    const raw = readTagValue(reader, item.type, item.count, item.valueFieldRel);
    if (raw === null || raw === '') continue;
    const formatted = spec.format ? spec.format(raw) : String(raw);
    if (formatted) {
      addEntry({ group: 'EXIF', label: spec.label, value: formatted, sensitive: spec.sensitive });
    }
  }

  if (exifIfdOffset) {
    const exifIfd = readIfdEntries(reader, exifIfdOffset);
    for (const item of exifIfd) {
      const spec = EXIF_TAGS[item.tag];
      if (!spec) continue;
      const raw = readTagValue(reader, item.type, item.count, item.valueFieldRel);
      if (raw === null || raw === '') continue;
      const formatted = spec.format ? spec.format(raw) : String(raw);
      if (formatted) {
        addEntry({ group: 'EXIF', label: spec.label, value: formatted, sensitive: spec.sensitive });
      }
    }
  }

  let hasGps = false;
  if (gpsIfdOffset) {
    const gpsIfd = readIfdEntries(reader, gpsIfdOffset);
    let latRef = '';
    let latArr = null;
    let lonRef = '';
    let lonArr = null;
    let altitude = null;
    let gpsDate = null;

    for (const item of gpsIfd) {
      const raw = readTagValue(reader, item.type, item.count, item.valueFieldRel);
      if (raw === null || raw === '') continue;
      if (item.tag === 0x0001) latRef = String(raw);
      else if (item.tag === 0x0002) latArr = raw;
      else if (item.tag === 0x0003) lonRef = String(raw);
      else if (item.tag === 0x0004) lonArr = raw;
      else if (item.tag === 0x0006 && typeof raw === 'number' && Number.isFinite(raw)) {
        altitude = raw;
      } else if (item.tag === 0x001d) {
        gpsDate = String(raw);
      }
    }

    const lat = dmsToDecimal(latArr, latRef);
    const lon = dmsToDecimal(lonArr, lonRef);
    if (lat !== null && lon !== null) {
      hasGps = true;
      const latLabel = `${Math.abs(lat).toFixed(4)} ${lat >= 0 ? 'N' : 'S'}`;
      const lonLabel = `${Math.abs(lon).toFixed(4)} ${lon >= 0 ? 'E' : 'W'}`;
      addEntry({
        group: 'GPS',
        label: 'GPS Location',
        value: `${latLabel}, ${lonLabel}`,
        sensitive: true,
      });
    }
    if (altitude !== null) {
      hasGps = true;
      addEntry({
        group: 'GPS',
        label: 'GPS Altitude',
        value: `${Math.round(altitude)} m`,
        sensitive: true,
      });
    }
    if (gpsDate) {
      hasGps = true;
      addEntry({
        group: 'GPS',
        label: 'GPS Date',
        value: gpsDate,
        sensitive: true,
      });
    }
  }

  return { hasGps };
}

function parseXmpBuffer(buf, addEntry) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return;
  const text = buf.toString('utf8');

  const attrPatterns = [
    { regex: /\bxmp:CreatorTool="([^"]+)"/i, label: 'Software', sensitive: false },
    { regex: /\bxmp:CreateDate="([^"]+)"/i, label: 'Capture Date', sensitive: false },
    { regex: /\bphotoshop:City="([^"]+)"/i, label: 'City', sensitive: true },
    { regex: /\bphotoshop:Country="([^"]+)"/i, label: 'Country', sensitive: true },
    { regex: /\baux:Lens="([^"]+)"/i, label: 'Lens Model', sensitive: false },
    { regex: /\baux:SerialNumber="([^"]+)"/i, label: 'Serial Number', sensitive: true },
  ];

  const elemPatterns = [
    { regex: /<xmp:CreatorTool>([^<]+)<\/xmp:CreatorTool>/i, label: 'Software', sensitive: false },
    { regex: /<xmp:CreateDate>([^<]+)<\/xmp:CreateDate>/i, label: 'Capture Date', sensitive: false },
    { regex: /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>[\s\S]*?<\/dc:creator>/i, label: 'Artist', sensitive: true },
    { regex: /<photoshop:City>([^<]+)<\/photoshop:City>/i, label: 'City', sensitive: true },
    { regex: /<photoshop:Country>([^<]+)<\/photoshop:Country>/i, label: 'Country', sensitive: true },
    { regex: /<aux:Lens>([^<]+)<\/aux:Lens>/i, label: 'Lens Model', sensitive: false },
    { regex: /<aux:SerialNumber>([^<]+)<\/aux:SerialNumber>/i, label: 'Serial Number', sensitive: true },
  ];

  for (const pat of [...attrPatterns, ...elemPatterns]) {
    const match = text.match(pat.regex);
    if (match && match[1]) {
      addEntry({ group: 'XMP', label: pat.label, value: match[1], sensitive: pat.sensitive });
    }
  }
}

const IPTC_DATASETS = {
  0x50: { label: 'Author', sensitive: true },
  0x5a: { label: 'City', sensitive: true },
  0x65: { label: 'Country', sensitive: true },
  0x74: { label: 'Copyright', sensitive: false },
  0x78: { label: 'Caption', sensitive: false },
};

function parseIptcBuffer(buf, addEntry) {
  if (!Buffer.isBuffer(buf) || buf.length < 5) return;
  let offset = 0;
  let safety = 0;
  while (offset + 5 <= buf.length && safety < 200) {
    safety += 1;
    if (buf[offset] !== 0x1c) {
      offset += 1;
      continue;
    }
    const record = buf[offset + 1];
    const dataset = buf[offset + 2];
    const len = buf.readUInt16BE(offset + 3);
    offset += 5;
    if (len >= 0x8000 || offset + len > buf.length) {
      break;
    }
    if (record === 0x02 && IPTC_DATASETS[dataset] && len > 0) {
      const spec = IPTC_DATASETS[dataset];
      const val = buf.subarray(offset, offset + len).toString('utf8');
      addEntry({ group: 'IPTC', label: spec.label, value: val, sensitive: spec.sensitive });
    }
    offset += len;
  }
}

export function extractImageMetadata(sharpMeta) {
  const meta = sharpMeta || {};
  const entries = [];
  const seen = new Set();

  const addEntry = ({ group, label, value, sensitive = false }) => {
    const cleaned = sanitizeValue(value);
    if (!cleaned) return;
    const dedupeKey = `${label.toLowerCase()}|${cleaned.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    entries.push({ group, label, value: cleaned, sensitive: Boolean(sensitive) });
  };

  let hasGps = false;
  try {
    const exifRes = parseExifBuffer(meta.exif, addEntry);
    hasGps = exifRes.hasGps;
  } catch {
    // Ignore malformed EXIF segments; presence flag remains true.
  }

  try {
    parseXmpBuffer(meta.xmp, addEntry);
  } catch {
    // Ignore malformed XMP segments.
  }

  try {
    parseIptcBuffer(meta.iptc, addEntry);
  } catch {
    // Ignore malformed IPTC segments.
  }

  const hasExif = Boolean(meta.exif && meta.exif.length > 0);
  const hasXmp = Boolean(meta.xmp && meta.xmp.length > 0);
  const hasIptc = Boolean(meta.iptc && meta.iptc.length > 0);

  return {
    hasExif,
    hasXmp,
    hasIptc,
    hasAny: hasExif || hasXmp || hasIptc,
    hasGps,
    exifBytes: meta.exif?.length || 0,
    xmpBytes: meta.xmp?.length || 0,
    iptcBytes: meta.iptc?.length || 0,
    entries,
  };
}
