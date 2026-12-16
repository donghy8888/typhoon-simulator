/**
 * 全年模拟（简化版）：按星期推进冷空气 / 副高，并自动生成台风。
 * 不做逐日动力模式；状态连续（本周接上周），带少量随机，好玩即可。
 */
(function (global) {
  'use strict';

  var WEEKS_PER_YEAR = 52;
  var HOURS_PER_WEEK = 24 * 7;

  function mulberry32(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 第 week（0-based）对应的公历月日（非闰，从 1 月 1 日算） */
  function dateFromWeek(week) {
    var dayOfYear = Math.min(364, Math.max(0, week) * 7); // 0..364
    var mdays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    var m = 1;
    var d = dayOfYear + 1;
    for (var i = 0; i < 12; i++) {
      if (d <= mdays[i]) {
        m = i + 1;
        break;
      }
      d -= mdays[i];
    }
    return { month: m, day: d, dayOfYear: dayOfYear + 1 };
  }

  function monthFromWeek(week) {
    return dateFromWeek(week).month;
  }

  function dekadFromWeek(week) {
    var day = dateFromWeek(week).day;
    if (day <= 10) return 1;
    if (day <= 20) return 2;
    return 3;
  }

  /** 季节背景：冷空气气候强度 0..1（冬高夏低） */
  function seasonalColdBackground(month) {
    var table = {
      1: 0.88, 2: 0.82, 3: 0.62, 4: 0.42, 5: 0.28,
      6: 0.18, 7: 0.10, 8: 0.12, 9: 0.28, 10: 0.48,
      11: 0.68, 12: 0.82
    };
    return table[month] != null ? table[month] : 0.4;
  }

  /** 爆发概率（每周） */
  function outbreakProb(month) {
    var table = {
      1: 0.55, 2: 0.50, 3: 0.42, 4: 0.28, 5: 0.16,
      6: 0.08, 7: 0.04, 8: 0.05, 9: 0.18, 10: 0.32,
      11: 0.45, 12: 0.52
    };
    return table[month] != null ? table[month] : 0.2;
  }

  /** 各月自动生成台风的基础概率（每周、每个候选区） */
  function genesisBaseProb(month) {
    var table = {
      1: 0.02, 2: 0.02, 3: 0.04, 4: 0.08, 5: 0.16,
      6: 0.28, 7: 0.38, 8: 0.40, 9: 0.36, 10: 0.22,
      11: 0.10, 12: 0.04
    };
    return table[month] != null ? table[month] : 0.1;
  }

  var GENESIS_BASINS = [
    { name: 'philippine_sea', lon0: 128, lon1: 148, lat0: 8, lat1: 18 },
    { name: 'south_china_sea', lon0: 110, lon1: 119, lat0: 10, lat1: 17 },
    { name: 'carolines', lon0: 135, lon1: 155, lat0: 5, lat1: 12 }
  ];

  function create(seed) {
    var s = seed == null ? (Date.now() & 0xffffffff) : (seed >>> 0);
    return {
      seed: s,
      rng: mulberry32(s),
      week: 0,
      hours: 0,
      phase: 'quiet', // quiet | outbreak | rebound
      phaseWeeksLeft: 0,
      coldIntensity: seasonalColdBackground(1),
      ridgeSouthAnom: 0, // ° 正=脊线相对气候偏南
      ridgeEastAnom: 0,  // ° 正=西界东撤
      stormSerial: 0,
      spawnedTotal: 0,
      history: [] // {week, phase, cold, south, east, spawned}
    };
  }

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  /**
   * 推进一周：冷空气 / 副高状态连续演化。
   * 返回本周摘要。
   */
  function stepWeek(ys) {
    if (!ys) return null;
    if (ys.week >= WEEKS_PER_YEAR) {
      return { done: true, week: ys.week };
    }

    var month = monthFromWeek(ys.week);
    var seasonal = seasonalColdBackground(month);
    var rng = ys.rng;

    // —— 相位机：quiet → outbreak → rebound → quiet ——
    if (ys.phaseWeeksLeft <= 0) {
      if (ys.phase === 'outbreak') {
        ys.phase = 'rebound';
        ys.phaseWeeksLeft = 1 + Math.floor(rng() * 3); // 1–3 周反攻
      } else if (ys.phase === 'rebound') {
        ys.phase = 'quiet';
        ys.phaseWeeksLeft = 0;
      } else if (ys.phase === 'quiet') {
        if (rng() < outbreakProb(month)) {
          ys.phase = 'outbreak';
          ys.phaseWeeksLeft = 2 + Math.floor(rng() * 3); // 2–4 周南下
        }
      }
    }

    var targetCold = seasonal;
    var targetSouth = 0;
    var targetEast = 0;
    if (ys.phase === 'outbreak') {
      targetCold = clamp(seasonal + 0.35 + rng() * 0.2, 0, 1);
      // 冷空气强 → 脊明显南压；冬春可南压更多
      targetSouth = 2.5 + targetCold * (month <= 4 || month >= 11 ? 7.5 : 5.0);
      targetEast = 2 + targetCold * 5;
      ys.phaseWeeksLeft -= 1;
    } else if (ys.phase === 'rebound') {
      // 冷空气减弱：副高北抬、西伸（南压距平变负/东撤收回）
      targetCold = clamp(seasonal * 0.45, 0, 1);
      targetSouth = -1.5 - (1 - seasonal) * 3.5; // 负=偏北
      targetEast = -1.5 - rng() * 2; // 负=西伸
      ys.phaseWeeksLeft -= 1;
    } else {
      targetCold = seasonal + (rng() - 0.5) * 0.08;
      targetSouth = (rng() - 0.5) * 1.2;
      targetEast = (rng() - 0.5) * 1.0;
    }

    // 连续平滑：本周 = 上周惯性 + 本周目标
    var a = 0.42;
    ys.coldIntensity = clamp(ys.coldIntensity * (1 - a) + targetCold * a, 0, 1);
    ys.ridgeSouthAnom = clamp(
      ys.ridgeSouthAnom * (1 - a) + targetSouth * a,
      -8,
      12
    );
    ys.ridgeEastAnom = clamp(
      ys.ridgeEastAnom * (1 - a) + targetEast * a,
      -6,
      10
    );

    var snap = {
      week: ys.week,
      month: month,
      phase: ys.phase,
      cold: ys.coldIntensity,
      south: ys.ridgeSouthAnom,
      east: ys.ridgeEastAnom,
      spawned: 0
    };
    ys.history.push(snap);

    ys.week += 1;
    ys.hours = ys.week * HOURS_PER_WEEK;

    return {
      done: ys.week >= WEEKS_PER_YEAR,
      week: ys.week,
      month: monthFromWeek(Math.min(ys.week, WEEKS_PER_YEAR - 1)),
      phase: ys.phase,
      coldIntensity: ys.coldIntensity,
      ridgeSouthAnom: ys.ridgeSouthAnom,
      ridgeEastAnom: ys.ridgeEastAnom,
      snap: snap
    };
  }

  /**
   * 按当前距平改造气候副高环：脊线南压 / 西界东撤。
   * 南界贴 0°N 不动；北缘与中高纬点平移。
   */
  function applyAnomalyToFugen(fugenList, southAnom, eastAnom) {
    var south = +southAnom || 0;
    var east = +eastAnom || 0;
    return (fugenList || []).map(function (f) {
      var ring = (f.ring || []).map(function (pt) {
        var lon = pt[0];
        var lat = pt[1];
        var nlat = lat;
        if (lat > 1.5) {
          // 越靠北，南压越多（保持南界）
          var w = clamp((lat - 1.5) / 28, 0, 1);
          nlat = lat - south * w;
        }
        var nlon = lon;
        if (east && lon < 135) {
          var we = clamp((135 - lon) / 35, 0, 1);
          nlon = lon + east * we;
        }
        nlat = clamp(nlat, 0, 50);
        nlon = clamp(nlon, 100, 181);
        return [nlon, nlat];
      });
      return { id: f.id, name: f.name, ring: ring };
    });
  }

  /** 北方冷高压示意多边形（随 coldIntensity 南扩） */
  function coldHighRing(ys) {
    var c = ys ? ys.coldIntensity : 0.5;
    var southLat = 52 - c * 28; // 强冷可到 ~24°N
    var west = 102;
    var east = 128 + c * 8;
    var north = 58;
    var mid = (southLat + north) * 0.55;
    return [
      [west, southLat],
      [west + 6, southLat - 1.2 * c],
      [(west + east) * 0.5, southLat - 0.6 * c],
      [east - 4, southLat],
      [east, mid],
      [east - 2, north],
      [west + 4, north],
      [west, mid + 2],
      [west, southLat]
    ];
  }

  function meanRidgeLat(fugenList) {
    if (!fugenList || !fugenList.length) return null;
    var ring = fugenList[0].ring || [];
    var sum = 0;
    var n = 0;
    for (var i = 0; i < ring.length; i++) {
      var lat = ring[i][1];
      var lon = ring[i][0];
      // 北缘点：纬度较高且非南界
      if (lat > 8 && lon > 105 && lon < 170) {
        sum += lat;
        n++;
      }
    }
    return n ? sum / n : null;
  }

  /**
   * 尝试在各生成区生成台风。
   * getSst(lon,lat)、inFugenSolid、existing[{lon,lat}] 由调用方注入。
   * 返回新生成员初始字段数组（尚未写入 track 完整态也可）。
   */
  function tryGenesis(ys, opts) {
    opts = opts || {};
    var month = monthFromWeek(Math.max(0, ys.week - 1)); // 刚 step 完则 week 已+1，用上周月份
    if (ys.week === 0) month = 1;
    // stepWeek 后 week 已前进；用 history 末条月份更准
    if (ys.history && ys.history.length) {
      month = ys.history[ys.history.length - 1].month;
    }
    var base = genesisBaseProb(month);
    var getSst = opts.getSst || function () { return 28; };
    var inSolid = opts.inFugenSolid || function () { return false; };
    var existing = opts.existing || [];
    var fugen = opts.fugen || [];
    var maxNew = opts.maxNew != null ? opts.maxNew : 2;
    var aliveCap = opts.aliveCap != null ? opts.aliveCap : 5;
    var aliveCount = existing.filter(function (m) { return m.alive !== false; }).length;
    var born = [];
    var rng = ys.rng;

    if (aliveCount >= aliveCap) return born;

    for (var b = 0; b < GENESIS_BASINS.length; b++) {
      if (born.length >= maxNew) break;
      if (aliveCount + born.length >= aliveCap) break;
      if (rng() > base) continue;

      var basin = GENESIS_BASINS[b];
      var picked = null;
      for (var attempt = 0; attempt < 8; attempt++) {
        var lon = basin.lon0 + rng() * (basin.lon1 - basin.lon0);
        var lat = basin.lat0 + rng() * (basin.lat1 - basin.lat0);
        var sst = getSst(lon, lat);
        if (!(sst >= 26.5)) continue;
        // 生成在副高南侧边缘或实体内（靠空圈走）；避开已有台风
        var far = true;
        for (var i = 0; i < existing.length; i++) {
          var e = existing[i];
          if (e.alive === false) continue;
          var dlon = (e.lon - lon) * Math.cos((lat * Math.PI) / 180);
          var dlat = e.lat - lat;
          if (Math.hypot(dlon, dlat) < 8) {
            far = false;
            break;
          }
        }
        for (var j = 0; j < born.length; j++) {
          var bj = born[j];
          var dlon2 = (bj.lon - lon) * Math.cos((lat * Math.PI) / 180);
          var dlat2 = bj.lat - lat;
          if (Math.hypot(dlon2, dlat2) < 8) {
            far = false;
            break;
          }
        }
        if (!far) continue;
        // 略偏好副高南缘：太北（西风带）不要
        if (lat > 22 && month >= 6 && month <= 9) {
          // 盛夏允许稍北，但仍限制
          if (lat > 20 && rng() < 0.5) continue;
        }
        picked = { lon: lon, lat: lat, sst: sst, basin: basin.name };
        break;
      }
      if (!picked) continue;

      ys.stormSerial += 1;
      ys.spawnedTotal += 1;
      var vmax = 17.2 + rng() * 12; // TD–STS 左右
      born.push({
        lon: picked.lon,
        lat: picked.lat,
        vmax: vmax,
        sst: picked.sst,
        basin: picked.basin,
        name: '自动' + ys.stormSerial,
        serial: ys.stormSerial
      });
    }

    if (ys.history && ys.history.length && born.length) {
      ys.history[ys.history.length - 1].spawned = born.length;
    }
    return born;
  }


  /** 台风中心气压近似（hPa）：风速越大越低 */
  function typhoonCentralPressure(vmax) {
    var v = Math.max(0, +vmax || 0);
    // ~1012 at TD；强台风可到 950 以下
    return 1012 - Math.pow(Math.max(0, v - 12), 1.18) * 0.62;
  }

  /**
   * 冷高压中心位置（随强度南扩）。
   */
  function coldHighCenter(ys) {
    var c = ys ? ys.coldIntensity : 0.5;
    var southAnom = ys ? ys.ridgeSouthAnom : 0;
    return {
      lon: 112 + Math.max(0, southAnom) * 0.4,
      lat: 48 - c * 18 - Math.max(0, southAnom) * 0.35,
      p: 1016 + c * 22 + Math.max(0, southAnom) * 0.8 // 冬强可 ~1035–1040
    };
  }

  /** 副高主体代表点（脊线中段附近） */
  function fugenHighCenter(fugenList, month) {
    var mo = Number(month) || 7;
    var lon = 135;
    var lat = 22;
    if (fugenList && fugenList[0] && fugenList[0].ring) {
      var ring = fugenList[0].ring;
      var sumLat = 0, n = 0, best = null, bestLat = -999;
      for (var i = 0; i < ring.length; i++) {
        var la = ring[i][1], lo = ring[i][0];
        if (la > 8 && lo > 115 && lo < 160) {
          sumLat += la;
          n++;
          if (la > bestLat) {
            bestLat = la;
            best = { lon: lo, lat: la };
          }
        }
      }
      if (best) {
        lon = best.lon;
        // 放在脊线南侧一点，仍在高压体内
        lat = Math.max(12, best.lat - (mo >= 6 && mo <= 9 ? 8 : 5));
      } else if (n) {
        lat = sumLat / n - 6;
      }
    }
    // 副高中心气压：夏强冬弱
    var seasonal = (mo >= 6 && mo <= 9) ? 1024 : (mo === 5 || mo === 10 ? 1020 : 1016);
    return { lon: lon, lat: lat, p: seasonal };
  }

  /**
   * 简化海平面气压（hPa）：季节背景 + 北方冷高压 + 副高脊 + 台风低压。
   * members: [{lon,lat,vmax,alive}]
   */
  function slpAt(lon, lat, ys, fugenList, members, month) {
    var mo = Number(month) || 1;
    var c = ys ? ys.coldIntensity : seasonalColdBackground(mo);
    // 背景：北高南低；夏季大陆略低
    var bg = 1013 + (lat - 20) * 0.22;
    if (mo >= 6 && mo <= 8 && lon < 125 && lat > 22 && lat < 45) {
      bg -= 4 + c * 2; // 大陆热低压倾向
    }
    if (mo <= 3 || mo >= 11) {
      bg += Math.max(0, lat - 25) * 0.15;
    }

    var ch = coldHighCenter(ys);
    var dlon = (lon - ch.lon) * Math.cos((lat * Math.PI) / 180);
    var dlat = lat - ch.lat;
    var r2 = dlon * dlon + dlat * dlat;
    var coldSig = 10 + c * 8;
    var coldAmp = Math.max(0, ch.p - 1013);
    bg += coldAmp * Math.exp(-r2 / (2 * coldSig * coldSig));

    var fh = fugenHighCenter(fugenList, mo);
    var flon = (lon - fh.lon) * Math.cos((lat * Math.PI) / 180);
    var flat = lat - fh.lat;
    var fr2 = flon * flon + flat * flat;
    var fSig = 14;
    var fAmp = Math.max(2, fh.p - 1012);
    bg += fAmp * 0.55 * Math.exp(-fr2 / (2 * fSig * fSig));

    var list = members || [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.alive === false) continue;
      var pMin = typhoonCentralPressure(m.vmax);
      var drop = Math.max(0, 1010 - pMin);
      var tlon = (lon - m.lon) * Math.cos((lat * Math.PI) / 180);
      var tlat = lat - m.lat;
      var tr2 = tlon * tlon + tlat * tlat;
      var tSig = 2.2 + Math.min(4, (m.vmax || 20) / 18);
      bg -= drop * Math.exp(-tr2 / (2 * tSig * tSig));
    }
    return bg;
  }

  var SLP_LEVELS = [1000, 1004, 1008, 1012, 1016, 1020, 1024, 1028, 1032, 1036];

  /**
   * 粗网格海平面气压等值线。返回 [{level, lines:[[[lon,lat],...],...]}]
   */
  function slpIsolines(ys, fugenList, members, month, opts) {
    opts = opts || {};
    var lon0 = opts.lon0 != null ? opts.lon0 : 100;
    var lat0 = opts.lat0 != null ? opts.lat0 : 0;
    var lon1 = opts.lon1 != null ? opts.lon1 : 180;
    var lat1 = opts.lat1 != null ? opts.lat1 : 55;
    var d = opts.d != null ? opts.d : 2.5;
    var nx = Math.floor((lon1 - lon0) / d) + 1;
    var ny = Math.floor((lat1 - lat0) / d) + 1;
    var grid = new Array(ny);
    for (var iy = 0; iy < ny; iy++) {
      grid[iy] = new Array(nx);
      var lat = lat0 + iy * d;
      for (var ix = 0; ix < nx; ix++) {
        var lon = lon0 + ix * d;
        grid[iy][ix] = slpAt(lon, lat, ys, fugenList, members, month);
      }
    }

    function lerp(a, b, va, vb, level) {
      if (Math.abs(vb - va) < 1e-9) return a;
      var t = (level - va) / (vb - va);
      return a + t * (b - a);
    }

    function segsForLevel(level) {
      var segs = [];
      for (var iy = 0; iy < ny - 1; iy++) {
        for (var ix = 0; ix < nx - 1; ix++) {
          var x0 = lon0 + ix * d, x1 = lon0 + (ix + 1) * d;
          var y0 = lat0 + iy * d, y1 = lat0 + (iy + 1) * d;
          var v00 = grid[iy][ix], v10 = grid[iy][ix + 1];
          var v01 = grid[iy + 1][ix], v11 = grid[iy + 1][ix + 1];
          var idx = 0;
          if (v00 >= level) idx |= 1;
          if (v10 >= level) idx |= 2;
          if (v11 >= level) idx |= 4;
          if (v01 >= level) idx |= 8;
          if (idx === 0 || idx === 15) continue;
          var top = [lerp(x0, x1, v00, v10, level), y0];
          var right = [x1, lerp(y0, y1, v10, v11, level)];
          var bottom = [lerp(x0, x1, v01, v11, level), y1];
          var left = [x0, lerp(y0, y1, v00, v01, level)];
          var edges = [];
          // standard marching squares cases (simplified pairings)
          var table = {
            1: [left, top], 2: [top, right], 3: [left, right],
            4: [right, bottom], 5: [left, top, right, bottom], // saddle approx: two segs
            6: [top, bottom], 7: [left, bottom],
            8: [bottom, left], 9: [top, bottom], 10: [top, right, bottom, left],
            11: [right, bottom], 12: [right, left], 13: [top, right], 14: [left, top]
          };
          // Fix ambiguous: use two-segment for 5 and 10
          if (idx === 5) {
            segs.push([left, top]);
            segs.push([right, bottom]);
            continue;
          }
          if (idx === 10) {
            segs.push([top, right]);
            segs.push([bottom, left]);
            continue;
          }
          var pair = table[idx];
          if (pair && pair.length === 2) segs.push(pair);
        }
      }
      return stitchSegs(segs);
    }

    function near(a, b) {
      return Math.abs(a[0] - b[0]) < d * 0.6 && Math.abs(a[1] - b[1]) < d * 0.6;
    }

    function stitchSegs(segs) {
      var unused = segs.map(function (s) { return s.slice(); });
      var lines = [];
      while (unused.length) {
        var line = unused.pop();
        var grown = true;
        while (grown) {
          grown = false;
          for (var i = unused.length - 1; i >= 0; i--) {
            var s = unused[i];
            if (near(line[line.length - 1], s[0])) {
              line.push(s[1]);
              unused.splice(i, 1);
              grown = true;
            } else if (near(line[line.length - 1], s[1])) {
              line.push(s[0]);
              unused.splice(i, 1);
              grown = true;
            } else if (near(line[0], s[1])) {
              line.unshift(s[0]);
              unused.splice(i, 1);
              grown = true;
            } else if (near(line[0], s[0])) {
              line.unshift(s[1]);
              unused.splice(i, 1);
              grown = true;
            }
          }
        }
        if (line.length >= 2) lines.push(line);
      }
      return lines;
    }

    var levels = opts.levels || SLP_LEVELS;
    var out = [];
    for (var li = 0; li < levels.length; li++) {
      var level = levels[li];
      var lines = segsForLevel(level).filter(function (ln) { return ln.length >= 4; });
      if (lines.length) out.push({ level: level, lines: lines });
    }
    return out;
  }

  /** 供标注用的 H/L 列表 */
  function pressureLabels(ys, fugenList, members, month) {
    var labels = [];
    var ch = coldHighCenter(ys);
    labels.push({
      kind: 'H',
      lon: ch.lon,
      lat: ch.lat,
      p: Math.round(ch.p),
      role: 'cold'
    });
    var fh = fugenHighCenter(fugenList, month);
    labels.push({
      kind: 'H',
      lon: fh.lon,
      lat: fh.lat,
      p: Math.round(fh.p),
      role: 'fugen'
    });
    var list = members || [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.alive === false) continue;
      labels.push({
        kind: 'L',
        lon: m.lon,
        lat: m.lat,
        p: Math.round(typhoonCentralPressure(m.vmax)),
        role: 'typhoon',
        name: m.autoName || m.name || ''
      });
    }
    return labels;
  }

  function formatDateLabel(week) {
    var w = Math.min(WEEKS_PER_YEAR - 1, Math.max(0, week));
    var d = dateFromWeek(w);
    return d.month + '月' + d.day + '日 · 第' + (w + 1) + '周';
  }

  global.TyYearSim = {
    WEEKS_PER_YEAR: WEEKS_PER_YEAR,
    HOURS_PER_WEEK: HOURS_PER_WEEK,
    GENESIS_BASINS: GENESIS_BASINS,
    create: create,
    stepWeek: stepWeek,
    dateFromWeek: dateFromWeek,
    monthFromWeek: monthFromWeek,
    dekadFromWeek: dekadFromWeek,
    seasonalColdBackground: seasonalColdBackground,
    outbreakProb: outbreakProb,
    genesisBaseProb: genesisBaseProb,
    applyAnomalyToFugen: applyAnomalyToFugen,
    coldHighRing: coldHighRing,
    meanRidgeLat: meanRidgeLat,
    tryGenesis: tryGenesis,
    formatDateLabel: formatDateLabel,
    mulberry32: mulberry32,
    typhoonCentralPressure: typhoonCentralPressure,
    coldHighCenter: coldHighCenter,
    fugenHighCenter: fugenHighCenter,
    slpAt: slpAt,
    SLP_LEVELS: SLP_LEVELS,
    slpIsolines: slpIsolines,
    pressureLabels: pressureLabels
  };
})(typeof window !== 'undefined' ? window : globalThis);
