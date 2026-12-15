// QR Code encoder (byte mode, error-correction level M, versions 1–6) — no external dependency.
// Usage: WBQR.svg("WB-KAT29075-1215-04", 220) -> SVG string
(function () {
  // [total codewords, ec per block, [[blocks, dataCw], ...]]
  const VER = {
    1: [26, 10, [[1, 16]]], 2: [44, 16, [[1, 28]]], 3: [70, 26, [[1, 44]]],
    4: [100, 18, [[2, 32]]], 5: [134, 24, [[2, 43]]], 6: [172, 16, [[4, 27]]],
  };
  const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };

  // GF(256)
  const EXP = new Array(512), LOG = new Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

  function rsGen(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
      const ng = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= mul(g[j], EXP[i]); }
      g = ng;
    }
    return g;
  }
  function rsEc(data, n) {
    const g = rsGen(n), res = data.concat(new Array(n).fill(0));
    for (let i = 0; i < data.length; i++) {
      const c = res[i];
      if (c) for (let j = 0; j < g.length; j++) res[i + j] ^= mul(g[j], c);
    }
    return res.slice(data.length);
  }

  function encode(text, forceMask) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let ver = 1;
    for (; ver <= 6; ver++) {
      const cap = VER[ver][2].reduce((s, [b, d]) => s + b * d, 0);
      if (4 + 8 + bytes.length * 8 <= cap * 8) break;
    }
    if (ver > 6) throw new Error("ข้อความยาวเกินไปสำหรับ QR");
    const [, ecPer, groups] = VER[ver];
    const dataCap = groups.reduce((s, [b, d]) => s + b * d, 0);

    // bit stream
    const bits = [];
    const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
    put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8));
    put(0, Math.min(4, dataCap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const cw = [];
    for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(""), 2));
    for (let p = 0; cw.length < dataCap; p++) cw.push(p % 2 ? 0x11 : 0xec);

    // blocks + interleave
    const blocks = []; let k = 0;
    groups.forEach(([n, d]) => { for (let i = 0; i < n; i++) { const blk = cw.slice(k, k + d); k += d; blocks.push({ d: blk, e: rsEc(blk, ecPer) }); } });
    const out = [];
    const maxD = Math.max(...blocks.map((b) => b.d.length));
    for (let i = 0; i < maxD; i++) blocks.forEach((b) => { if (i < b.d.length) out.push(b.d[i]); });
    for (let i = 0; i < ecPer; i++) blocks.forEach((b) => out.push(b.e[i]));

    // matrix
    const size = ver * 4 + 17;
    const M = Array.from({ length: size }, () => new Array(size).fill(0));
    const F = Array.from({ length: size }, () => new Array(size).fill(false)); // function modules
    const set = (c, r, v) => { M[r][c] = v ? 1 : 0; F[r][c] = true; };
    const finder = (c, r) => {
      for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx <= 7; dx++) {
        const xx = c + dx, yy = r + dy;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        set(xx, yy, ring !== 2 && ring !== 4);
      }
    };
    finder(0, 0); finder(size - 7, 0); finder(0, size - 7);
    for (let i = 0; i < size; i++) { if (!F[6][i]) set(i, 6, i % 2 === 0); if (!F[i][6]) set(6, i, i % 2 === 0); }
    const al = ALIGN[ver];
    al.forEach((ay) => al.forEach((ax) => {
      if (F[ay][ax]) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    // reserve format areas
    for (let i = 0; i < 9; i++) { if (!F[8][i]) set(i, 8, 0); if (!F[i][8]) set(8, i, 0); }
    for (let i = 0; i < 8; i++) { set(size - 1 - i, 8, 0); set(8, size - 1 - i, 0); }
    set(8, size - 8, 1); // dark module

    // place data
    const allBits = [];
    out.forEach((b) => { for (let i = 7; i >= 0; i--) allBits.push((b >>> i) & 1); });
    let bi = 0, up = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) {
        const y = up ? size - 1 - v : v;
        for (let j = 0; j < 2; j++) {
          const xx = right - j;
          if (F[y][xx]) continue;
          M[y][xx] = bi < allBits.length ? allBits[bi++] : 0;
        }
      }
      up = !up;
    }

    const MASKS = [
      (c, r) => (c + r) % 2 === 0, (c, r) => r % 2 === 0, (c) => c % 3 === 0, (c, r) => (c + r) % 3 === 0,
      (c, r) => (Math.floor(c / 3) + Math.floor(r / 2)) % 2 === 0, (c, r) => ((c * r) % 2) + ((c * r) % 3) === 0,
      (c, r) => (((c * r) % 2) + ((c * r) % 3)) % 2 === 0, (c, r) => (((c + r) % 2) + ((c * r) % 3)) % 2 === 0,
    ];
    function withMask(m) {
      const A = M.map((row) => row.slice());
      for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!F[r][c] && MASKS[m](c, r)) A[r][c] ^= 1;
      // format bits (EC level M = 0b00)
      const data = (0 << 3) | m; let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const fb = ((data << 10) | rem) ^ 0x5412;
      const bit = (i) => (fb >>> i) & 1;
      const s = (c, r, v) => { A[r][c] = v; };
      for (let i = 0; i <= 5; i++) s(8, i, bit(i));
      s(8, 7, bit(6)); s(8, 8, bit(7)); s(7, 8, bit(8));
      for (let i = 9; i < 15; i++) s(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) s(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) s(8, size - 15 + i, bit(i));
      s(8, size - 8, 1);
      return A;
    }
    function penalty(A) {
      let p = 0;
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < size; i++) {
        let run = 1;
        for (let j = 1; j < size; j++) {
          const a = pass ? A[j][i] : A[i][j], b = pass ? A[j - 1][i] : A[i][j - 1];
          if (a === b) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
        }
      }
      for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
        const v = A[r][c]; if (v === A[r][c + 1] && v === A[r + 1][c] && v === A[r + 1][c + 1]) p += 3;
      }
      const dark = A.flat().reduce((s, v) => s + v, 0);
      p += Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10;
      return p;
    }
    if (forceMask !== undefined) return withMask(forceMask);
    let best = null, bestP = Infinity;
    for (let m = 0; m < 8; m++) { const A = withMask(m), pp = penalty(A); if (pp < bestP) { bestP = pp; best = A; } }
    return best;
  }

  function svg(text, px) {
    const A = encode(text), n = A.length, q = 4, tot = n + q * 2;
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (A[r][c]) d += `M${c + q},${r + q}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${tot} ${tot}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR ${text}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
  }
  window.WBQR = { encode, svg };
})();
