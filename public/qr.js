'use strict';
// QR codes (ISO/IEC 18004), drawn in the page: byte mode, error correction level M (15% of the code can be damaged or
// dirty and it still reads), versions 1 to 10 (up to 213 characters), the mask with the lowest penalty. No library:
// SITHUB serves its own scripts. Used for the shelf cards' codes (inventory.js); a scanner reads it as it types any
// barcode. qrMatrix(text) → rows of true (dark) / false; qrSvg(text, { mm }) → an SVG of it, the quiet zone included.

const QR_EC_M = [null, // [EC codewords per block, blocks in group 1, data codewords each, blocks in group 2, data codewords each]
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]];
const QR_ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  // the smallest version it fits in
  let ver = 1;
  for (; ver <= 10; ver++) { const e = QR_EC_M[ver]; const cap = e[1] * e[2] + e[3] * e[4]; if (4 + (ver < 10 ? 8 : 16) + 8 * bytes.length <= cap * 8) break; }
  if (ver > 10) throw new Error('Too long for a QR code here');
  const [ecLen, g1, d1, g2, d2] = QR_EC_M[ver]; const capacity = g1 * d1 + g2 * d2;
  // the data: byte mode, its length, the bytes, a terminator, then padding to fill the version
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, capacity * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xEC; data.length < capacity; pad ^= 0xEC ^ 0x11) data.push(pad);
  // Reed–Solomon error correction for each block, then the blocks interleaved
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z & 0xFF; };
  const divisor = new Array(ecLen).fill(0); divisor[ecLen - 1] = 1;
  for (let i = 0, root = 1; i < ecLen; i++, root = mul(root, 2)) for (let j = 0; j < ecLen; j++) { divisor[j] = mul(divisor[j], root); if (j + 1 < ecLen) divisor[j] ^= divisor[j + 1]; }
  const ecOf = (block) => { const r = new Array(ecLen).fill(0); for (const b of block) { const f = b ^ r.shift(); r.push(0); for (let i = 0; i < ecLen; i++) r[i] ^= mul(divisor[i], f); } return r; };
  const blocks = []; let at = 0;
  for (let i = 0; i < g1 + g2; i++) { const n = i < g1 ? d1 : d2; const blk = data.slice(at, at + n); at += n; blocks.push({ data: blk, ec: ecOf(blk) }); }
  const code = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const b of blocks) if (i < b.data.length) code.push(b.data[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) code.push(b.ec[i]);
  // the grid: finder, timing and alignment patterns, the format and version areas, then the data
  const size = ver * 4 + 17;
  const mod = Array.from({ length: size }, () => new Array(size).fill(false)); const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { mod[y][x] = !!dark; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const x = cx + dx; const y = cy + dy; if (x < 0 || y < 0 || x >= size || y >= size) continue; const d = Math.max(Math.abs(dx), Math.abs(dy)); set(x, y, d !== 2 && d !== 4);
  }
  const al = QR_ALIGN[ver]; const n = al.length;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const format = (mask) => {
    const v = (0 << 3) | mask; let r = v; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const b = ((v << 10) | r) ^ 0x5412; const bit = (i) => (b >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (ver >= 7) {
    let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25);
    const b = (ver << 12) | r;
    for (let i = 0; i < 18; i++) { const bit = (b >>> i) & 1; const a = size - 11 + (i % 3); const c = Math.floor(i / 3); set(a, c, bit); set(c, a, bit); }
  }
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j; const up = ((right + 1) & 2) === 0; const y = up ? size - 1 - v : v;
      if (!fn[y][x] && k < code.length * 8) { mod[y][x] = ((code[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
    }
  }
  // the mask: each tried, the one leaving the fewest confusing patterns kept
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];
  const applyMask = (m) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[m](x, y)) mod[y][x] = !mod[y][x]; };
  const penalty = () => {
    let p = 0; const line = (get) => {
      for (let a = 0; a < size; a++) {
        let run = 1; for (let b = 1; b <= size; b++) { if (b < size && get(a, b) === get(a, b - 1)) run++; else { if (run >= 5) p += 3 + run - 5; run = 1; } }
        for (let b = 0; b + 10 < size; b++) {
          const s = Array.from({ length: 11 }, (_, i) => (get(a, b + i) ? 1 : 0)).join('');
          if (s === '10111010000' || s === '00001011101') p += 40;
        }
      }
    };
    line((a, b) => mod[a][b]); line((a, b) => mod[b][a]);
    let dark = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (mod[y][x]) dark++;
      if (x + 1 < size && y + 1 < size && mod[y][x] === mod[y][x + 1] && mod[y][x] === mod[y + 1][x] && mod[y][x] === mod[y + 1][x + 1]) p += 3;
    }
    return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  };
  let best = 0; let bestP = Infinity;
  for (let m = 0; m < 8; m++) { applyMask(m); format(m); const pm = penalty(); if (pm < bestP) { bestP = pm; best = m; } applyMask(m); }
  applyMask(best); format(best);
  return mod;
}

// the code as an SVG, mm across (its quiet zone of 4 modules included)
function qrSvg(text, { mm = 20 } = {}) {
  const m = qrMatrix(text); const q = 4; const n = m.length + 2 * q;
  let d = '';
  m.forEach((row, y) => { let x = 0; while (x < row.length) { if (!row[x]) { x++; continue; } let e = x; while (e < row.length && row[e]) e++; d += `M${x + q} ${y + q}h${e - x}v1h${x - e}z`; x = e; } });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${mm}mm" height="${mm}mm" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
