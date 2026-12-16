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

  /**
   * 全年模拟生成区：覆盖南海到马绍尔群岛以东（约 108°–175°E）。
   * 纬度按季节取 lat0..lat1 的一部分（冬半年偏南，盛夏可到 ~22°N）。
   */
  var GENESIS_BASINS = [
    { name: 'south_china_sea', lon0: 108, lon1: 120, lat0: 8, lat1: 20 },
    { name: 'philippine_sea', lon0: 124, lon1: 148, lat0: 5, lat1: 22 },
    { name: 'guam_micronesia', lon0: 145, lon1: 163, lat0: 5, lat1: 20 },
    { name: 'marshall_east', lon0: 158, lon1: 175, lat0: 5, lat1: 18 }
  ];

  /** ENSO 状态 */
  var ENSO_KEYS = ['neutral', 'nino', 'nina'];
  var ENSO_LABELS = { neutral: '中性', nino: '厄尔尼诺', nina: '拉尼娜' };

  function normalizeEnso(k) {
    return ENSO_KEYS.indexOf(k) >= 0 ? k : 'neutral';
  }

  function ensoLabel(k) {
    return ENSO_LABELS[normalizeEnso(k)];
  }

  /**
   * 各生成区权重：
   *  - 中性：全海域较均衡
   *  - 厄尔尼诺：148°–175°E 更容易生成，南海比重略降
   *  - 拉尼娜：南海与菲律宾海（110°–145°E）比重更高，155°E 以东很少
   */
  var ENSO_BASIN_WEIGHTS = {
    neutral: { south_china_sea: 1.0, philippine_sea: 1.2, guam_micronesia: 1.0, marshall_east: 0.8 },
    nino: { south_china_sea: 0.45, philippine_sea: 0.8, guam_micronesia: 1.6, marshall_east: 1.9 },
    nina: { south_china_sea: 1.6, philippine_sea: 1.9, guam_micronesia: 0.45, marshall_east: 0.06 }
  };

  /**
   * 副高平均位置的 ENSO 偏移：
   *  south 正=偏南；east 正=西界东撤（负=西伸）。
   *  厄尔尼诺：略偏南、偏西；拉尼娜：略偏北。
   */
  function ensoRidgeBias(k) {
    k = normalizeEnso(k);
    if (k === 'nino') return { south: 1.8, east: -2.5 };
    if (k === 'nina') return { south: -1.8, east: 0.6 };
    return { south: 0, east: 0 };
  }

  /** 季节纬度范围（5°–22°N） */
  function genesisLatRange(basin, month) {
    var lo = basin.lat0;
    var hi = basin.lat1;
    var top;
    if (month >= 6 && month <= 9) top = 22;
    else if (month === 5 || month === 10) top = 19;
    else if (month === 4 || month === 11) top = 16;
    else top = 14;
    hi = Math.min(hi, top);
    if (month >= 6 && month <= 10) lo = Math.max(lo, 6);
    if (hi < lo + 2) hi = lo + 2;
    return [lo, hi];
  }

  function create(seed, enso) {
    var s = seed == null ? (Date.now() & 0xffffffff) : (seed >>> 0);
    var ys0 = {
      seed: s,
      enso: normalizeEnso(enso),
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
      history: [], // {week, phase, cold, south, east, spawned, pattern}
      /** 当前引导风型（项目真实风型 ID）与已持续周数、本次计划持续周数（1–3） */
      steerPattern: 'clim',
      steerPatternName: STEER_PATTERN_NAMES.clim,
      steerPatternWeeks: 0,
      steerPatternHold: 1 + Math.floor(mulberry32(s ^ 0x9e3779b9)() * 3)
    };
    updateSteerPattern(ys0);
    return ys0;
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
    updateSteerPattern(ys);
    snap.pattern = ys.steerPattern;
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

  function pickWeightedBasin(rng, weights) {
    var total = 0;
    var i;
    for (i = 0; i < GENESIS_BASINS.length; i++) {
      total += Math.max(0, weights[GENESIS_BASINS[i].name] || 0);
    }
    if (!(total > 0)) return GENESIS_BASINS[Math.floor(rng() * GENESIS_BASINS.length)];
    var x = rng() * total;
    for (i = 0; i < GENESIS_BASINS.length; i++) {
      x -= Math.max(0, weights[GENESIS_BASINS[i].name] || 0);
      if (x <= 0) return GENESIS_BASINS[i];
    }
    return GENESIS_BASINS[GENESIS_BASINS.length - 1];
  }

  /**
   * 尝试生成台风。每周做 GENESIS_TRIALS 次独立尝试，每次按 ENSO 权重抽一个生成区。
   * getSst(lon,lat)、isLand(lon,lat)、existing[{lon,lat}] 由调用方注入。
   * 要求 SST ≥ 26.5℃、不在陆地、远离已有台风。
   * 返回新生成员初始字段数组。
   */
  var GENESIS_TRIALS = 3;
  var GENESIS_TRIAL_SCALE = 0.8;

  function tryGenesis(ys, opts) {
    opts = opts || {};
    var month = monthFromWeek(Math.max(0, ys.week - 1)); // 刚 step 完则 week 已+1，用上周月份
    if (ys.week === 0) month = 1;
    // stepWeek 后 week 已前进；用 history 末条月份更准
    if (ys.history && ys.history.length) {
      month = ys.history[ys.history.length - 1].month;
    }
    var base = genesisBaseProb(month) * GENESIS_TRIAL_SCALE;
    var weights = ENSO_BASIN_WEIGHTS[normalizeEnso(ys.enso)];
    var getSst = opts.getSst || function () { return 28; };
    var isLand = opts.isLand || function () { return false; };
    var existing = opts.existing || [];
    var maxNew = opts.maxNew != null ? opts.maxNew : 2;
    var aliveCap = opts.aliveCap != null ? opts.aliveCap : 5;
    var aliveCount = existing.filter(function (m) { return m.alive !== false; }).length;
    var born = [];
    var rng = ys.rng;

    if (aliveCount >= aliveCap) return born;

    for (var b = 0; b < GENESIS_TRIALS; b++) {
      if (born.length >= maxNew) break;
      if (aliveCount + born.length >= aliveCap) break;
      if (rng() > base) continue;

      var basin = pickWeightedBasin(rng, weights);
      var latR = genesisLatRange(basin, month);
      var picked = null;
      for (var attempt = 0; attempt < 10; attempt++) {
        var lon = basin.lon0 + rng() * (basin.lon1 - basin.lon0);
        var lat = latR[0] + rng() * (latR[1] - latR[0]);
        if (isLand(lon, lat)) continue;
        var sst = getSst(lon, lat);
        if (!(sst >= 26.5)) continue;
        // 避开已有台风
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



  /**
   * 项目里真实存在的引导风型（STEER_DEKADS 6–10 月各旬）：
   *   clim 气候平均（1991–2020） | west_ext 副高强西伸 | east_ret 副高东退偏弱
   *   south_shift 脊线偏南 | ridge_break 副高断裂/双环 | north_shift 副高偏北
   * 全年模拟动态切换只用其中四种形态：强西伸 / 偏北 / 东退 / 气候平均。
   */
  var STEER_PATTERN_NAMES = {
    clim: '气候平均',
    west_ext: '副高强西伸',
    east_ret: '副高东退偏弱',
    south_shift: '脊线偏南',
    ridge_break: '副高断裂/双环',
    north_shift: '副高偏北'
  };
  var YEAR_STEER_PATTERNS = ['clim', 'west_ext', 'north_shift', 'east_ret'];

  function steerPatternName(key) {
    return STEER_PATTERN_NAMES[key] || STEER_PATTERN_NAMES.clim;
  }

  /** 该风型在当前月/旬是否有真实 NCEP 旬风场 */
  function steerPatternAvailable(key, month, dekad) {
    var W = (typeof window !== 'undefined') ? window : global;
    var DK = W && W.STEER_DEKADS;
    var rec = DK && DK.dekads ? DK.dekads[month + '-' + dekad] : null;
    if (!rec || !Array.isArray(rec.patterns)) return false;
    for (var i = 0; i < rec.patterns.length; i++) if (rec.patterns[i].key === key) return true;
    return false;
  }

  /**
   * 按当前副高形态（含 ENSO 平均偏移）+ 相位 给出本周“想要”的风型。
   *  south 正=偏南；east 正=西界东撤（负=西伸）。
   */
  function desiredSteerPattern(ys) {
    var bias = ensoRidgeBias(ys.enso);
    var south = (ys.ridgeSouthAnom || 0) + 0.5 * bias.south;
    var east = (ys.ridgeEastAnom || 0) + 0.5 * bias.east;
    var westExt = -east;
    if (east >= 3.0) return 'east_ret';
    if (south >= 2.0) return 'west_ext';
    if (south <= -0.5) return 'north_shift';
    if (westExt >= 1.0) return 'west_ext';
    if (ys.phase === 'rebound' && south <= 1.0) return 'north_shift';
    if (ys.phase === 'outbreak' && south >= 1.2) return 'west_ext';
    return 'clim';
  }

  /**
   * 更新当前引导风型：有持续性（每次切换后保持 1–3 周），到期后再看形态是否需要切换。
   * 另：若当前形态与风型明显矛盾（如东退却仍是强西伸），至少持续 1 周后允许提前切换。
   */
  function updateSteerPattern(ys) {
    if (!ys) return 'clim';
    var want = desiredSteerPattern(ys);
    var cur = ys.steerPattern || 'clim';
    if (ys.steerPatternWeeks == null) ys.steerPatternWeeks = 0;
    if (!ys.steerPatternHold) ys.steerPatternHold = 1 + Math.floor(ys.rng() * 3);
    var held = ys.steerPatternWeeks;
    var conflict = false;
    if (cur !== want) {
      // 明显矛盾：当前风型与目标属于相反形态
      if ((cur === 'west_ext' && (want === 'east_ret' || want === 'north_shift')) ||
          (cur === 'east_ret' && want === 'west_ext') ||
          (cur === 'north_shift' && want === 'west_ext')) conflict = true;
    }
    if (cur !== want && (held >= ys.steerPatternHold || (conflict && held >= 1))) {
      ys.steerPattern = want;
      ys.steerPatternWeeks = 1;
      ys.steerPatternHold = 1 + Math.floor(ys.rng() * 3);
    } else {
      ys.steerPattern = cur;
      ys.steerPatternWeeks = held + 1;
    }
    ys.steerPatternName = steerPatternName(ys.steerPattern);
    return ys.steerPattern;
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
    ENSO_KEYS: ENSO_KEYS,
    ENSO_LABELS: ENSO_LABELS,
    ENSO_BASIN_WEIGHTS: ENSO_BASIN_WEIGHTS,
    normalizeEnso: normalizeEnso,
    ensoLabel: ensoLabel,
    ensoRidgeBias: ensoRidgeBias,
    genesisLatRange: genesisLatRange,
    create: create,
    stepWeek: stepWeek,
    dateFromWeek: dateFromWeek,
    monthFromWeek: monthFromWeek,
    dekadFromWeek: dekadFromWeek,
    seasonalColdBackground: seasonalColdBackground,
    outbreakProb: outbreakProb,
    genesisBaseProb: genesisBaseProb,
    applyAnomalyToFugen: applyAnomalyToFugen,
    meanRidgeLat: meanRidgeLat,
    tryGenesis: tryGenesis,
    formatDateLabel: formatDateLabel,
    mulberry32: mulberry32,
    STEER_PATTERN_NAMES: STEER_PATTERN_NAMES,
    YEAR_STEER_PATTERNS: YEAR_STEER_PATTERNS,
    steerPatternName: steerPatternName,
    steerPatternAvailable: steerPatternAvailable,
    desiredSteerPattern: desiredSteerPattern,
    updateSteerPattern: updateSteerPattern
  };
})(typeof window !== 'undefined' ? window : globalThis);
