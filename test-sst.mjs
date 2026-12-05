/**
 * Real monthly SST field regression: decode, bilinear, land mask, month/year switch, MPI numeric.
 */
import fs from 'fs';
import vm from 'vm';
import assert from 'assert';

const root = '/workspace/typhoon-simulator';
const sandbox = { console, Math, atob: (s) => Buffer.from(s, 'base64').toString('binary'), Buffer };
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
  'js/physics.js'
]) {
  vm.runInContext(fs.readFileSync(`${root}/${f}`, 'utf8'), sandbox, { filename: f });
}
const G = sandbox.TyGeo;
const P = sandbox.TyPhysics;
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

ok('TySst loaded', !!S && !!sandbox.SST_CLIM && !!sandbox.SST_2025 && !!sandbox.SST_2026);
ok('setActive clim Jul', S.setActive(7, null).ok);
const m = S.getActiveMeta();
ok('meta 0.5 grid', m && m.d === 0.5 && m.nx > 100 && m.ny > 80, JSON.stringify(m));

const scs = S.getSst(115, 15);
ok('SCS Jul clim warm', scs > 28 && scs < 31, scs);
const ne = S.getSst(150, 40);
ok('NE Jul clim cooler', ne < 24, ne);
const land = S.getSstOrNaN(108, 34); // inland China (Shaanxi)
ok('inland masked via OrNaN', !Number.isFinite(land), land);
const beijing = S.getSstOrNaN(116.4, 39.9);
ok('Beijing masked via OrNaN', !Number.isFinite(beijing), beijing);

// month switch
S.setActive(1, null);
const jan = S.getSst(130, 20);
S.setActive(8, null);
const aug = S.getSst(130, 20);
ok('Jan colder than Aug subtropical', jan < aug, { jan, aug });

// 2026 vs clim
S.setActive(7, null);
const climJul = S.getSst(140, 20);
S.setActive(7, 2026);
const yJul = S.getSst(140, 20);
ok('2026 jul numeric', Number.isFinite(yJul), yJul);
ok('2026 vs clim differ or both valid', Number.isFinite(climJul) && Number.isFinite(yJul), { climJul, yJul });
// They may be close; check at least both ocean-plausible
ok('2026 jul ocean range', yJul > 24 && yJul < 32, yJul);

// 2025 full year observed
S.setActive(7, 2025);
const y25Jul = S.getSst(140, 20);
ok('2025 jul numeric', Number.isFinite(y25Jul), y25Jul);
ok('2025 jul ocean range', y25Jul > 24 && y25Jul < 32, y25Jul);
S.setActive(1, 2025);
const y25Jan = S.getSst(130, 20);
S.setActive(8, 2025);
const y25Aug = S.getSst(130, 20);
ok('2025 Jan colder than Aug subtropical', y25Jan < y25Aug, { y25Jan, y25Aug });
S.setActive(12, 2025);
const y25Dec = S.getSst(140, 20);
ok('2025 Dec observed (no clim fallback)', S.getActiveMeta() && S.getActiveMeta().year === 2025, S.getActiveMeta());
ok('2025 Dec ocean numeric', Number.isFinite(y25Dec), y25Dec);
const inland25 = S.getSstOrNaN(116.4, 39.9);
ok('2025 Beijing still masked', !Number.isFinite(inland25), inland25);
S.setActive(7, null);
const climJul2 = S.getSst(140, 20);
S.setActive(7, 2025);
const y25Jul2 = S.getSst(140, 20);
ok('2025 jul vs clim both valid', Number.isFinite(climJul2) && Number.isFinite(y25Jul2), { climJul2, y25Jul2 });

// Dec 2026 missing → clim fallback
const fb = S.setActive(12, 2026);
ok('Dec 2026 falls back', fb.ok && (fb.year == null || fb.fallback), fb);

// geo.getSst uses TySst
S.setActive(7, null);
const g = G.getSst(115, 15, G.defaultSstRegions());
ok('geo.getSst matches TySst', Math.abs(g - S.getSst(115, 15)) < 1e-6, { g });

// MPI / intensity still numeric
const tend = P.intensityTendency(115, 15, 35, g);
ok('intensityTendency numeric', Number.isFinite(tend.dV) && Number.isFinite(tend.mpi), tend);

// isolines exist
S.setActive(7, null);
const lines265 = S.isolines(26.5);
const lines28 = S.isolines(28);
ok('isolines 26.5', lines265.length > 0, lines265.length);
ok('isolines 28', lines28.length > 0, lines28.length);

// no rectangle helper left in redraw conceptually — check source
const app = fs.readFileSync(root + '/js/app.js', 'utf8');
const redraw = app.slice(app.indexOf('function redrawSst'), app.indexOf('function scheduleRedrawSst'));
ok('redrawSst has no L.rectangle', !redraw.includes('L.rectangle'), 'found rectangle');

console.log('OK', passed, 'tests');
