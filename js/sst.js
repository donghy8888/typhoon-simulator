/**
 * 真实月平均海温场（NOAA OISST v2.1 → 0.5° 打包）。
 * 依赖：js/sst-clim-data.js（必选）、js/sst-2025-data.js / js/sst-2026-data.js（年份模式可选）。
 */
(function (global) {
  'use strict';

  const MISSING = -32768;

  /** @type {Float32Array|null} active month grid (ny*nx), NaN = land/missing */
  let active = null;
  let meta = null; // {lon0,lat0,d,nx,ny,...}
  let activeMonth = 7;
  let activeYear = null; // null = clim
  const decoded = { clim: null, y2025: null, y2026: null }; // month -> Float32Array

  function b64ToU8(b64) {
    const B = (typeof Buffer !== 'undefined') ? Buffer
      : (typeof global !== 'undefined' && global.Buffer) ? global.Buffer
      : (typeof globalThis !== 'undefined' && globalThis.Buffer) ? globalThis.Buffer
      : null;
    if (B) return new Uint8Array(B.from(b64, 'base64'));
    const ato = (typeof atob === 'function') ? atob
      : (typeof globalThis !== 'undefined' && typeof globalThis.atob === 'function') ? globalThis.atob
      : null;
    if (!ato) throw new Error('TySst: no base64 decoder');
    const bin = ato(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function decodePack(pack) {
    if (!pack || !pack.data_b64) return null;
    const u8 = b64ToU8(pack.data_b64);
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const nx = pack.nx, ny = pack.ny;
    const months = pack.months || [];
    const nCells = nx * ny;
    const byMonth = Object.create(null);
    for (let mi = 0; mi < months.length; mi++) {
      const arr = new Float32Array(nCells);
      const base = mi * nCells * 2;
      for (let i = 0; i < nCells; i++) {
        const v = view.getInt16(base + i * 2, true);
        arr[i] = (v === MISSING || v === pack.missing) ? NaN : v / 10;
      }
      byMonth[months[mi]] = arr;
    }
    return {
      lon0: pack.lon0,
      lat0: pack.lat0,
      d: pack.d,
      nx: nx,
      ny: ny,
      months: months.slice(),
      byMonth: byMonth,
      source: pack.source || '',
      period: pack.period || '',
      kind: pack.kind || '',
      year: pack.year || null
    };
  }

  function ensureDecoded() {
    if (!decoded.clim && global.SST_CLIM) {
      decoded.clim = decodePack(global.SST_CLIM);
    }
    if (!decoded.y2025 && global.SST_2025) {
      decoded.y2025 = decodePack(global.SST_2025);
    }
    if (!decoded.y2026 && global.SST_2026) {
      decoded.y2026 = decodePack(global.SST_2026);
    }
  }

  function pickPack(year) {
    ensureDecoded();
    if (year === 2025 && decoded.y2025) return decoded.y2025;
    if (year === 2026 && decoded.y2026) return decoded.y2026;
    return decoded.clim;
  }

  /**
   * Switch active monthly field.
   * @param {number} month 1–12
   * @param {number|null|undefined} year null/undefined/'' → climatology; 2025/2026 → observed
   * @returns {{ok:boolean, month:number, year:number|null, source:string, fallback?:string}}
   */
  function setActive(month, year) {
    ensureDecoded();
    month = Math.max(1, Math.min(12, Number(month) || 7));
    let yr = year == null || year === '' ? null : Number(year);
    if (!Number.isFinite(yr)) yr = null;

    let pack = pickPack(yr);
    let fallback = null;
    if ((yr === 2025 || yr === 2026) && pack && pack.byMonth && !pack.byMonth[month]) {
      // e.g. December 2026 not published yet → clim for that month
      fallback = 'clim_missing_' + yr + '_month';
      pack = decoded.clim;
      yr = null;
    }
    if (!pack || !pack.byMonth || !pack.byMonth[month]) {
      // last resort: July clim
      pack = decoded.clim;
      month = (pack && pack.byMonth && pack.byMonth[month]) ? month : 7;
      if (!pack || !pack.byMonth[month]) {
        active = null;
        meta = null;
        return { ok: false, month: month, year: yr, source: '' };
      }
    }
    active = pack.byMonth[month];
    meta = {
      lon0: pack.lon0, lat0: pack.lat0, d: pack.d, nx: pack.nx, ny: pack.ny,
      source: pack.source, period: pack.period, kind: pack.kind
    };
    activeMonth = month;
    activeYear = yr;
    return {
      ok: true,
      month: activeMonth,
      year: activeYear,
      source: meta.source || '',
      fallback: fallback || undefined
    };
  }

  function fallbackSst(lon, lat) {
    return Math.max(18, 30 - lat * 0.18);
  }

  /** Nearest ocean sample (no land), or NaN */
  function sampleNearestOcean(lon, lat) {
    if (!active || !meta) return NaN;
    const { lon0, lat0, d, nx, ny } = meta;
    let ix = Math.round((lon - lon0) / d);
    let iy = Math.round((lat - lat0) / d);
    if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) return NaN;
    const v0 = active[iy * nx + ix];
    if (Number.isFinite(v0)) return v0;
    // search expanding ring for nearest ocean (for coast / mask edges)
    for (let r = 1; r <= 3; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = ix + dx, y = iy + dy;
          if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
          const v = active[y * nx + x];
          if (Number.isFinite(v)) return v;
        }
      }
    }
    return NaN;
  }

  /**
   * Bilinear SST at (lon,lat). Ocean-aware: only finite ocean corners participate.
   * Land / fully-masked → NaN (caller may fallback). Physics uses fallbackSst via getSst.
   */
  function sampleBilinear(lon, lat, allowNearest) {
    if (!active || !meta) return NaN;
    const { lon0, lat0, d, nx, ny } = meta;
    const xf = (lon - lon0) / d;
    const yf = (lat - lat0) / d;
    if (xf < -0.5 || yf < -0.5 || xf > nx - 0.5 || yf > ny - 0.5) return NaN;
    let x0 = Math.floor(xf);
    let y0 = Math.floor(yf);
    let tx = xf - x0;
    let ty = yf - y0;
    if (x0 < 0) { x0 = 0; tx = 0; }
    if (y0 < 0) { y0 = 0; ty = 0; }
    if (x0 >= nx - 1) { x0 = nx - 2; tx = 1; }
    if (y0 >= ny - 1) { y0 = ny - 2; ty = 1; }
    if (x0 < 0 || y0 < 0) {
      return allowNearest ? sampleNearestOcean(lon, lat) : NaN;
    }

    const i00 = y0 * nx + x0;
    const v00 = active[i00], v10 = active[i00 + 1];
    const v01 = active[i00 + nx], v11 = active[i00 + nx + 1];
    const fins = [];
    const wts = [];
    function push(v, w) {
      if (Number.isFinite(v) && w > 0) { fins.push(v); wts.push(w); }
    }
    push(v00, (1 - tx) * (1 - ty));
    push(v10, tx * (1 - ty));
    push(v01, (1 - tx) * ty);
    push(v11, tx * ty);
    if (!fins.length) {
      return allowNearest ? sampleNearestOcean(lon, lat) : NaN;
    }
    let sw = 0, sv = 0;
    for (let i = 0; i < fins.length; i++) { sw += wts[i]; sv += fins[i] * wts[i]; }
    return sv / sw;
  }

  /** Physics-facing: always returns a number */
  function getSst(lon, lat) {
    const v = sampleBilinear(lon, lat, true);
    if (Number.isFinite(v)) return v;
    return fallbackSst(lon, lat);
  }

  /** Display-facing: NaN over land / missing (no nearest-ocean bleed) */
  function getSstOrNaN(lon, lat) {
    return sampleBilinear(lon, lat, false);
  }

  function getActiveMeta() {
    return meta ? {
      lon0: meta.lon0, lat0: meta.lat0, d: meta.d, nx: meta.nx, ny: meta.ny,
      month: activeMonth, year: activeYear,
      source: meta.source, period: meta.period
    } : null;
  }

  function getActiveGrid() {
    return active;
  }

  /**
   * Marching-squares isoline polylines for one level.
   * Returns array of rings as [[lat,lon], ...] (Leaflet order).
   */
  function isolines(level) {
    if (!active || !meta) return [];
    const { lon0, lat0, d, nx, ny } = meta;
    const segs = [];

    function val(ix, iy) {
      const v = active[iy * nx + ix];
      return Number.isFinite(v) ? v : null;
    }
    function lerp(a, b, va, vb) {
      if (va === vb) return 0.5;
      return (level - va) / (vb - va);
    }
    // cell corners: 0=(x,y), 1=(x+1,y), 2=(x+1,y+1), 3=(x,y+1)
    for (let iy = 0; iy < ny - 1; iy++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const v0 = val(ix, iy), v1 = val(ix + 1, iy);
        const v2 = val(ix + 1, iy + 1), v3 = val(ix, iy + 1);
        if (v0 == null || v1 == null || v2 == null || v3 == null) continue;
        let code = 0;
        if (v0 >= level) code |= 1;
        if (v1 >= level) code |= 2;
        if (v2 >= level) code |= 4;
        if (v3 >= level) code |= 8;
        if (code === 0 || code === 15) continue;
        const x0 = lon0 + ix * d, y0 = lat0 + iy * d;
        function edge(e) {
          // 0 bottom, 1 right, 2 top, 3 left — return [lat,lon]
          if (e === 0) {
            const t = lerp(0, 1, v0, v1);
            return [y0, x0 + t * d];
          }
          if (e === 1) {
            const t = lerp(0, 1, v1, v2);
            return [y0 + t * d, x0 + d];
          }
          if (e === 2) {
            const t = lerp(0, 1, v3, v2);
            return [y0 + d, x0 + t * d];
          }
          const t = lerp(0, 1, v0, v3);
          return [y0 + t * d, x0];
        }
        // standard MS cases (ambiguous 5/10: pick one diagonal)
        const cases = {
          1: [0, 3], 2: [0, 1], 3: [3, 1], 4: [1, 2],
          5: [0, 1, 3, 2], 6: [0, 2], 7: [3, 2], 8: [2, 3],
          9: [0, 2], 10: [0, 3, 1, 2], 11: [1, 2], 12: [1, 3],
          13: [0, 1], 14: [0, 3]
        };
        const edges = cases[code];
        if (!edges) continue;
        for (let k = 0; k < edges.length; k += 2) {
          segs.push([edge(edges[k]), edge(edges[k + 1])]);
        }
      }
    }
    return stitch(segs);
  }

  function stitch(segs) {
    // greedy stitch into polylines
    const unused = segs.map(function (s) { return s.slice(); });
    const lines = [];
    const eps = 1e-6;
    function near(a, b) {
      return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
    }
    while (unused.length) {
      let line = unused.pop();
      let grew = true;
      while (grew) {
        grew = false;
        for (let i = unused.length - 1; i >= 0; i--) {
          const s = unused[i];
          if (near(line[line.length - 1], s[0])) {
            line.push(s[1]); unused.splice(i, 1); grew = true;
          } else if (near(line[line.length - 1], s[1])) {
            line.push(s[0]); unused.splice(i, 1); grew = true;
          } else if (near(line[0], s[1])) {
            line.unshift(s[0]); unused.splice(i, 1); grew = true;
          } else if (near(line[0], s[0])) {
            line.unshift(s[1]); unused.splice(i, 1); grew = true;
          }
        }
      }
      if (line.length >= 2) lines.push(line);
    }
    return lines;
  }

  // init default July clim if data present
  if (global.SST_CLIM) setActive(7, null);

  global.TySst = {
    setActive: setActive,
    getSst: getSst,
    getSstOrNaN: getSstOrNaN,
    getActiveMeta: getActiveMeta,
    getActiveGrid: getActiveGrid,
    isolines: isolines,
    fallbackSst: fallbackSst,
    MISSING: MISSING
  };
})(typeof window !== 'undefined' ? window : globalThis);
