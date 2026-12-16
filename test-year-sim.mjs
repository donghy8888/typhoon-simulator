/**
 * 全年模拟回归：按周推进、冷空气南下副高偏南、反攻回北、自动生成台风、旧模式副高月函数仍可用。
 */
import fs from 'fs';
import vm from 'vm';

const root = '/workspace/typhoon-simulator';
const sandbox = {
  console,
  Math,
  Date,
  atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  Buffer
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of [
  'js/sst-clim-data.js',
  'js/sst-2025-data.js',
  'js/sst-2026-data.js',
  'js/sst.js',
  'js/land-mask-data.js',
  'js/mountain-data.js',
  'js/steer-dekad-data.js',
  'js/geo.js',
  'js/physics.js',
  'js/year-sim.js'
]) {
  vm.runInContext(fs.readFileSync(root + '/' + f, 'utf8'), sandbox, { filename: f });
}

const G = sandbox.TyGeo;
const P = sandbox.TyPhysics;
const Y = sandbox.TyYearSim;
const S = sandbox.TySst;

let passed = 0;
function ok(name, cond, detail) {
  if (!cond) {
    console.error('FAIL', name, detail || '');
    process.exitCode = 1;
    throw new Error(name + ' ' + (detail || ''));
  }
  console.log('PASS', name);
  passed++;
}

ok('TyYearSim loaded', !!Y && Y.WEEKS_PER_YEAR === 52);
ok('date week0 Jan1', Y.dateFromWeek(0).month === 1 && Y.dateFromWeek(0).day === 1);
ok('date mid year ~Jul', Y.monthFromWeek(26) === 7, Y.dateFromWeek(26));
ok('date autumn ~Oct', Y.monthFromWeek(40) === 10, Y.dateFromWeek(40));

// 全年从 1 月开始、按周推进
const ys = Y.create(42);
ok('starts week0', ys.week === 0);
ok('jan coldish', ys.coldIntensity > 0.5);

let sawOutbreak = false;
let southDuringOutbreak = null;
let southBeforeOutbreak = ys.ridgeSouthAnom;
let northAfterRebound = null;
let minSouth = 99;
let maxNorthNeg = 99; // most negative south anom (= northward)

for (let i = 0; i < 20; i++) {
  const before = ys.ridgeSouthAnom;
  const prevPhase = ys.phase;
  const r = Y.stepWeek(ys);
  ok('step advances week', ys.week === i + 1);
  if (ys.phase === 'outbreak' || prevPhase === 'outbreak') {
    sawOutbreak = true;
    if (ys.ridgeSouthAnom > (southDuringOutbreak == null ? -999 : southDuringOutbreak)) {
      southDuringOutbreak = ys.ridgeSouthAnom;
    }
  }
  if (ys.phase === 'rebound') {
    northAfterRebound = ys.ridgeSouthAnom;
  }
  if (ys.ridgeSouthAnom < maxNorthNeg) maxNorthNeg = ys.ridgeSouthAnom;
  if (ys.ridgeSouthAnom > (minSouth === 99 ? -999 : minSouth)) {
    /* track max south */
  }
  if (ys.ridgeSouthAnom > (typeof minSouth === 'number' && minSouth !== 99 ? minSouth : -999)) {
    // rename confusion — track peakSouth
  }
}
ok('week advanced 20', ys.week === 20);
ok('saw outbreak in 20 weeks (seed42)', sawOutbreak, ys.history.map(h => h.phase).join(','));

// 专门构造：强制检查 outbreak 时 south > rebound 时
const ys2 = Y.create(7);
let peakSouth = -999;
let reboundSouth = 999;
let quietSouth = null;
for (let i = 0; i < 52; i++) {
  Y.stepWeek(ys2);
  const h = ys2.history[ys2.history.length - 1];
  if (h.phase === 'outbreak' && h.south > peakSouth) peakSouth = h.south;
  if (h.phase === 'rebound' && h.south < reboundSouth) reboundSouth = h.south;
}
ok('outbreak ridge more south than rebound', peakSouth > reboundSouth + 1.5, { peakSouth, reboundSouth });
ok('full year 52 weeks', ys2.week === 52);

// 副高异常：南下时 mean ridge 更南
S.setActive(1, null);
const fJan = G.fugenForMonth(1, 2, 'clim');
const fJanSouth = Y.applyAnomalyToFugen(fJan, 6, 3);
const lat0 = Y.meanRidgeLat(fJan);
const lat1 = Y.meanRidgeLat(fJanSouth);
ok('anomaly moves ridge south', lat1 < lat0 - 2, { lat0, lat1 });

const fJul = G.fugenForMonth(7, 2, 'clim');
const fJulNorth = Y.applyAnomalyToFugen(fJul, -4, -2);
const latJ0 = Y.meanRidgeLat(fJul);
const latJ1 = Y.meanRidgeLat(fJulNorth);
ok('rebound anomaly moves ridge north', latJ1 > latJ0 + 1, { latJ0, latJ1 });

// 旧模式月份仍可用
ok('old jul fugen', G.fugenForMonth(7, 2, 'clim')[0].ring.length > 5);
ok('old jun fugen', G.fugenForMonth(6, 1, 'clim')[0].id === 'wnp_slab');
ok('new jan fugen', G.fugenForMonth(1)[0].ring.length > 5);
ok('new dec fugen', G.fugenForMonth(12)[0].ring.length > 5);

// 自动生成台风（跑一年）
const ys3 = Y.create(99);
let spawned = 0;
let maxAlive = 0;
const members = [];
for (let w = 0; w < 52; w++) {
  Y.stepWeek(ys3);
  const month = ys3.history[ys3.history.length - 1].month;
  S.setActive(month, null);
  const fugen = Y.applyAnomalyToFugen(G.fugenForMonth(month, 2, 'clim'), ys3.ridgeSouthAnom, ys3.ridgeEastAnom);
  // age/kill some
  for (const m of members) {
    if (!m.alive) continue;
    m.age = (m.age || 0) + 1;
    if (m.age > 4) m.alive = false; // ~4 weeks life for cap test
  }
  const born = Y.tryGenesis(ys3, {
    getSst: (lon, lat) => S.getSst(lon, lat),
    inFugenSolid: (lon, lat) => G.inFugenSolid(lon, lat, fugen, null),
    existing: members,
    fugen,
    maxNew: 3,
    aliveCap: 7
  });
  for (const b of born) {
    members.push({ lon: b.lon, lat: b.lat, alive: true, age: 0, vmax: b.vmax });
    spawned++;
  }
  const alive = members.filter(m => m.alive).length;
  if (alive > maxAlive) maxAlive = alive;
}
ok('year auto-spawned some typhoons', spawned >= 5, { spawned, maxAlive, total: ys3.spawnedTotal });
ok('can have multiple alive', maxAlive >= 2, { maxAlive, spawned });
ok('spawnedTotal matches', ys3.spawnedTotal === spawned);

// 物理仍可 step 自动生成的点
S.setActive(8, null);
const fugenAug = G.fugenForMonth(8, 2, 'clim');
const m = {
  lon: 140, lat: 15, vmax: 32.7, alive: true,
  track: [{ lon: 140, lat: 15, vmax: 32.7, t: 0, u: -3, v: 1.5 }],
  phase: 't', sst: 29, u: -3, v: 1.5,
  arcLat0: null, sAcc: 0, cfgPerturb: null,
  etTimerHours: 0, endReason: null,
  etLon: null, etLat: null, etT: null, etReason: null
};
const hole = P.ensureBirthHole(m.lon, m.lat, m.vmax, fugenAug);
for (let i = 0; i < 24; i++) {
  P.stepMember(m, 1, { steerU: -3, steerV: 1.5, westerlyU: 8, betaStrength: 1, steerMonth: 8, steerDekad: 2, steerPattern: 'clim' }, fugenAug, G.defaultSstRegions(), hole);
}
ok('physics still moves auto-like member', m.track.length > 20 && (m.lon !== 140 || m.lat !== 15));


// —— 海温随月份变化（气候场）——
S.setActive(1, null);
const jan140 = S.getSst(140, 20);
const metaJan = S.getActiveMeta();
ok('sst active month 1', metaJan && metaJan.month === 1 && metaJan.year == null);
S.setActive(8, null);
const aug140 = S.getSst(140, 20);
const metaAug = S.getActiveMeta();
ok('sst active month 8', metaAug && metaAug.month === 8 && metaAug.year == null);
ok('Jan SST colder than Aug at 140E20N', jan140 < aug140 - 0.8, { jan140, aug140 });

// —— 路径强度点选取（与普通模式同一 cadence）——
const fakeTrack = [];
for (let h = 0; h <= 72; h += 1) {
  fakeTrack.push({ t: h, lon: 140 - h * 0.05, lat: 15 + h * 0.02, vmax: 20 + (h % 30) });
}
function selectMarks(track, dtH) {
  return track.filter(function (p) { return Math.abs((p.t / dtH) - Math.round(p.t / dtH)) < 1e-6 || p.t === 0; });
}
// mirror isTrackCadenceMark: t % dtH ~= 0
function cadence(track, dtH) {
  return track.filter(p => Math.abs((+p.t) % dtH) < 1e-6 || Math.abs((+p.t) % dtH - dtH) < 1e-6);
}
const m6 = cadence(fakeTrack, 6);
ok('6h intensity marks spaced', m6.length >= 10 && m6.length <= 15, m6.length);
ok('marks keep vmax for color', m6.every(p => p.vmax != null));


// —— 气压场代码已删除 ——
for (const k of ['coldHighRing', 'coldHighCenter', 'fugenHighCenter', 'slpAt', 'slpIsolines', 'pressureLabels', 'typhoonCentralPressure']) {
  ok('pressure api removed: ' + k, Y[k] === undefined);
}

// —— 生成区扩大 + ENSO ——
ok('genesis basins extend east to ~175E', Math.max(...Y.GENESIS_BASINS.map(b => b.lon1)) >= 170);
ok('genesis basins cover SCS west ~108E', Math.min(...Y.GENESIS_BASINS.map(b => b.lon0)) <= 110);

function runYears(enso, nYears) {
  const lons = [];
  let east155 = 0;
  let onLand = 0;
  const ridgeLats = [];
  for (let seed = 1; seed <= nYears; seed++) {
    const ys = Y.create(seed * 7919, enso);
    const members = [];
    // week 0
    for (let w = 0; w <= 52; w++) {
      const month = w === 0 ? 1 : ys.history[ys.history.length - 1].month;
      S.setActive(month, null);
      const bias = Y.ensoRidgeBias(enso);
      const fugen = Y.applyAnomalyToFugen(G.fugenForMonth(month, 2, 'clim'), ys.ridgeSouthAnom + bias.south, ys.ridgeEastAnom + bias.east);
      if (month >= 6 && month <= 9) ridgeLats.push(Y.meanRidgeLat(fugen));
      for (const m of members) {
        if (!m.alive) continue;
        m.age++;
        if (m.age > 3) m.alive = false;
      }
      const born = Y.tryGenesis(ys, {
        getSst: (lon, lat) => S.getSst(lon, lat),
        isLand: (lon, lat) => G.isLand(lon, lat),
        existing: members,
        fugen,
        maxNew: 3,
        aliveCap: 7
      });
      for (const bgen of born) {
        members.push({ lon: bgen.lon, lat: bgen.lat, alive: true, age: 0 });
        lons.push(bgen.lon);
        if (bgen.lon > 155) east155++;
        if (G.isLand(bgen.lon, bgen.lat)) onLand++;
      }
      if (w < 52) Y.stepWeek(ys);
    }
  }
  const mean = lons.reduce((x, y) => x + y, 0) / lons.length;
  const sorted = lons.slice().sort((x, y) => x - y);
  const meanRidge = ridgeLats.reduce((x, y) => x + y, 0) / ridgeLats.length;
  return {
    enso, n: lons.length, meanLon: +mean.toFixed(2),
    minLon: +sorted[0].toFixed(1), maxLon: +sorted[sorted.length - 1].toFixed(1),
    east155, east155Share: +(east155 / lons.length).toFixed(3),
    west145Share: +(lons.filter(x => x <= 145).length / lons.length).toFixed(3),
    onLand, summerRidgeLat: +meanRidge.toFixed(2)
  };
}
const stNeutral = runYears('neutral', 60);
const stNino = runYears('nino', 60);
const stNina = runYears('nina', 60);
console.log('GENESIS', JSON.stringify(stNeutral));
console.log('GENESIS', JSON.stringify(stNino));
console.log('GENESIS', JSON.stringify(stNina));
ok('neutral spawns across basin (east of 155E exists)', stNeutral.east155 > 0 && stNeutral.minLon < 120 && stNeutral.maxLon > 165, stNeutral);
ok('nino mean lon clearly east of neutral', stNino.meanLon > stNeutral.meanLon + 4, { nino: stNino.meanLon, neutral: stNeutral.meanLon });
ok('nina mean lon clearly west of neutral', stNina.meanLon < stNeutral.meanLon - 4, { nina: stNina.meanLon, neutral: stNeutral.meanLon });
ok('nina rare east of 155E', stNina.east155Share < 0.08, stNina);
ok('nino higher share east of 155E', stNino.east155Share > stNeutral.east155Share, { nino: stNino.east155Share, neutral: stNeutral.east155Share });
ok('no genesis on land', stNeutral.onLand + stNino.onLand + stNina.onLand === 0);
ok('nino ridge south of neutral (summer)', stNino.summerRidgeLat < stNeutral.summerRidgeLat - 0.8, { nino: stNino.summerRidgeLat, neutral: stNeutral.summerRidgeLat });
ok('nina ridge north of neutral (summer)', stNina.summerRidgeLat > stNeutral.summerRidgeLat + 0.8, { nina: stNina.summerRidgeLat, neutral: stNeutral.summerRidgeLat });


// —— 全年动态引导风型切换 ——
const legal = new Set();
{
  const DK = sandbox.STEER_DEKADS.dekads;
  for (const k of Object.keys(DK)) for (const p of DK[k].patterns) legal.add(p.key);
}
ok('legal pattern ids loaded', legal.has('clim') && legal.has('west_ext') && legal.has('east_ret') && legal.has('north_shift'), [...legal]);

function patternStats(enso, nYears) {
  const counts = {};
  let switches = 0, illegal = 0, yearsMulti = 0;
  const runs = [];
  const seqs = [];
  for (let seed = 1; seed <= nYears; seed++) {
    const ys = Y.create(seed * 104729, enso);
    const seq = [ys.steerPattern];
    for (let w = 0; w < 52; w++) { Y.stepWeek(ys); seq.push(ys.steerPattern); }
    seqs.push(seq);
    for (const k of seq) { counts[k] = (counts[k] || 0) + 1; if (!legal.has(k)) illegal++; }
    let sw = 0, r = 1;
    for (let i = 1; i < seq.length; i++) {
      if (seq[i] !== seq[i - 1]) { sw++; runs.push(r); r = 1; } else r++;
    }
    runs.push(r);
    switches += sw;
    if (new Set(seq).size >= 3) yearsMulti++;
  }
  runs.sort((a, b) => a - b);
  return { enso, counts, avgSwitches: +(switches / nYears).toFixed(1), illegal, yearsMultiShare: +(yearsMulti / nYears).toFixed(2), runMedian: runs[Math.floor(runs.length / 2)], seq0: seqs[0].join(',') };
}
const psN = patternStats('neutral', 60);
const psO = patternStats('nino', 60);
const psA = patternStats('nina', 60);
for (const ps of [psN, psO, psA]) console.log('PATTERN', JSON.stringify(ps));
for (const ps of [psN, psO, psA]) {
  ok('pattern ids legal (' + ps.enso + ')', ps.illegal === 0, ps);
  ok('multiple pattern switches per year (' + ps.enso + ')', ps.avgSwitches >= 6, ps);
  ok('most years see >=3 pattern types (' + ps.enso + ')', ps.yearsMultiShare >= 0.8, ps);
  ok('pattern persistence median 1-4 weeks (' + ps.enso + ')', ps.runMedian >= 1 && ps.runMedian <= 4, ps);
}
ok('neutral uses all four patterns', ['clim', 'west_ext', 'east_ret', 'north_shift'].every(k => psN.counts[k] > 0), psN.counts);
ok('nino tendency: west_ext more than neutral', (psO.counts.west_ext || 0) > (psN.counts.west_ext || 0), { nino: psO.counts, neutral: psN.counts });
ok('nina tendency: north_shift more than neutral', (psA.counts.north_shift || 0) > (psN.counts.north_shift || 0), { nina: psA.counts, neutral: psN.counts });

// 6–10 月有真实旬风场；1–5 / 11–12 月无旬风场 → 回退
ok('Jul-2 west_ext available', Y.steerPatternAvailable('west_ext', 7, 2));
ok('Oct-3 north_shift available', Y.steerPatternAvailable('north_shift', 10, 3));
ok('Jan no dekad field', !Y.steerPatternAvailable('west_ext', 1, 2) && !Y.steerPatternAvailable('clim', 1, 2));
ok('Dec no dekad field', !Y.steerPatternAvailable('east_ret', 12, 1));

// 物理：不同风型在黄线以南给出不同引导（确认风型确实生效）
{
  S.setActive(7, null);
  const fugen = G.fugenForMonth(7, 2, 'clim');
  const dirs = {};
  for (const key of ['clim', 'west_ext', 'east_ret', 'north_shift']) {
    const st = P.steeringAt(135, 15, { steerU: -3, steerV: 1.5, westerlyU: 8, betaStrength: 1, steerMonth: 7, steerDekad: 2, steerPattern: key }, fugen, null);
    dirs[key] = [+st.u.toFixed(2), +st.v.toFixed(2)];
  }
  console.log('STEER_DIRS', JSON.stringify(dirs));
  ok('pattern changes steering (west_ext vs clim)', dirs.west_ext[0] !== dirs.clim[0] || dirs.west_ext[1] !== dirs.clim[1], dirs);
  let threw = false;
  try {
    P.steeringAt(135, 15, { steerU: -3, steerV: 1.5, westerlyU: 8, betaStrength: 1, steerMonth: 1, steerDekad: 2, steerPattern: 'west_ext' }, G.fugenForMonth(1, 2, 'clim'), null);
  } catch (e) { threw = true; }
  ok('Jan steering with pattern does not throw', !threw);
}


// —— 全年生成数量接近真实西北太平洋水平（年均约 26–32 个）——
function annualCount(enso, nYears) {
  let tot = 0;
  const byMonth = {};
  const lons = [];
  let land = 0, cold = 0;
  for (let seed = 1; seed <= nYears; seed++) {
    const ys = Y.create(seed * 7919, enso);
    const members = [];
    for (let w = 0; w <= 52; w++) {
      const month = w === 0 ? 1 : ys.history[ys.history.length - 1].month;
      S.setActive(month, null);
      const bias = Y.ensoRidgeBias(enso);
      const fugen = Y.applyAnomalyToFugen(G.fugenForMonth(month, 2, 'clim'), ys.ridgeSouthAnom + bias.south, ys.ridgeEastAnom + bias.east);
      for (const m of members) { if (!m.alive) continue; m.age++; if (m.age > 3) m.alive = false; }
      const born = Y.tryGenesis(ys, {
        getSst: (lon, lat) => S.getSst(lon, lat),
        isLand: (lon, lat) => G.isLand(lon, lat),
        existing: members, fugen, maxNew: 3, aliveCap: 7
      });
      for (const b of born) {
        members.push({ lon: b.lon, lat: b.lat, alive: true, age: 0 });
        byMonth[month] = (byMonth[month] || 0) + 1;
        lons.push(b.lon);
        if (G.isLand(b.lon, b.lat)) land++;
        if (!(b.sst >= 26.5)) cold++;
      }
      if (w < 52) Y.stepWeek(ys);
    }
    tot += ys.spawnedTotal;
  }
  const per = {};
  for (let m = 1; m <= 12; m++) per[m] = +(((byMonth[m] || 0) / nYears).toFixed(2));
  return { enso, avg: +(tot / nYears).toFixed(2), per, meanLon: +(lons.reduce((a, b) => a + b, 0) / lons.length).toFixed(1), land, cold };
}
const acN = annualCount('neutral', 60);
const acO = annualCount('nino', 60);
const acA = annualCount('nina', 60);
for (const ac of [acN, acO, acA]) console.log('ANNUAL', JSON.stringify(ac));
for (const ac of [acN, acO, acA]) {
  ok('annual genesis 26-32 (' + ac.enso + ')', ac.avg >= 26 && ac.avg <= 32, ac.avg);
  const winter = ac.per[1] + ac.per[2] + ac.per[3] + ac.per[4];
  const peak = ac.per[7] + ac.per[8] + ac.per[9] + ac.per[10];
  ok('seasonality: Jan-Apr sparse, Jul-Oct peak (' + ac.enso + ')', winter < 3.5 && peak > winter * 4 && peak > ac.avg * 0.5, { winter, peak });
  ok('no land / cold genesis (' + ac.enso + ')', ac.land === 0 && ac.cold === 0, ac);
}
ok('annual: nino mean lon east of neutral', acO.meanLon > acN.meanLon + 4, { nino: acO.meanLon, neutral: acN.meanLon });
ok('annual: nina mean lon west of neutral', acA.meanLon < acN.meanLon - 4, { nina: acA.meanLon, neutral: acN.meanLon });

console.log('OK', passed, 'tests');
