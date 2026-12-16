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
    maxNew: 2,
    aliveCap: 5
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

console.log('OK', passed, 'tests');
