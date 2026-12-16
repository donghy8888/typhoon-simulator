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
    mulberry32: mulberry32
  };
})(typeof window !== 'undefined' ? window : globalThis);
