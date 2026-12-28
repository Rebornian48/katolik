/**
 * Import data gabungan gereja Katolik se-Indonesia dari CSV ke database.
 *
 * Sumber default: data/gereja-katolik-gabungan.csv (kolom:
 *   source, church_id, osm_uid, name, name_en, status, diocese, deanery,
 *   address, city, province, lat, lng, gmaps_url, url).
 *
 * - Baris dengan koordinat valid  -> upsertLocation (dedup + hanya isi field
 *   kosong, sehingga editan admin tidak tertimpa).
 * - Baris tanpa koordinat         -> antrian /admin/antrian (addToQueue).
 * - Tipe dipetakan dari kolom `status` ke tipe yang didukung skema
 *   (shrine/ziarah -> 'Ziarah'; seminary -> 'Seminari'; dst).
 *
 * Jalankan:
 *   npm run import:gabungan                 # dari file default
 *   npm run import:gabungan -- path/ke.csv  # dari file lain
 *   npm run import:gabungan -- --dry-run    # hanya ringkasan, tidak menulis DB
 */

const fs = require('fs');
const path = require('path');
const { upsertLocation, addToQueue, guessType, db } = require('./lib/scraper-common');
const { isNonIndonesia } = require('./lib/geo-filter');
const { ensureZiarahType } = require('./migrate-add-ziarah');
const { DB_PATH } = require('../db/db');

// ---------- Argumen ----------
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const fileArg = args.find((a) => !a.startsWith('--'));
const csvPath = fileArg
  ? path.resolve(fileArg)
  : path.join(__dirname, '..', 'data', 'gereja-katolik-gabungan.csv');

// ---------- Parser CSV (RFC 4180) ----------
function parseCSV(str) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (q) {
      if (c === '"') {
        if (str[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* abaikan */ }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ---------- Pemetaan nilai ----------

// Keuskupan Agung (archdiocese) Indonesia — sisanya diberi awalan "Keuskupan".
const ARCHDIOCESES = new Set([
  'jakarta', 'semarang', 'pontianak', 'medan', 'palembang',
  'merauke', 'makassar', 'kupang', 'ende', 'samarinda',
]);

function mapType(status, name) {
  const s = (status || '').toLowerCase();
  if (!s) return guessType(name);
  // Tipe eksplisit lebih dulu (urutan penting: "Tempat Ziarah ..., Paroki" -> Ziarah).
  if (s.includes('ziarah') || s.includes('shrine')) return 'Ziarah';
  if (s.includes('katedral') || s.includes('cathedral')) return 'Katedral';
  if (s.includes('seminary') || s.includes('seminari')) return 'Seminari';
  if (s.includes('monastery') || s.includes('pertapaan')) return 'Biara';
  if (s.includes('university') || s.includes('universitas') || s.includes('school') || s.includes('sekolah')) return 'Sekolah';
  if (s.includes('future')) return null; // belum berdiri -> lewati
  if (s === 'paroki') return 'Paroki';
  // Status gabungan/ambigu ("Paroki/Stasi/Kapel (OSM)", "Church", "Kapel / Stasi")
  // -> tebak dari nama (default Paroki). Jangan pakai substring "kapel" di status
  // gabungan, karena akan salah menandai semua titik OSM sebagai Kapel.
  return guessType(name);
}

function mapDiocese(d) {
  const v = (d || '').trim();
  if (!v) return null;
  if (/^keuskupan/i.test(v)) return v;
  return (ARCHDIOCESES.has(v.toLowerCase()) ? 'Keuskupan Agung ' : 'Keuskupan ') + v;
}

function mapProvince(p) {
  const v = (p || '').replace(/\s*\([^)]*\)\s*$/, '').trim(); // buang "(East Nusa Tenggara)"
  return v || null;
}

const clean = (v) => {
  const s = (v == null ? '' : String(v)).trim();
  return s || null;
};

// ---------- Baca & petakan ----------
if (!fs.existsSync(csvPath)) {
  console.error(`[import] File tidak ditemukan: ${csvPath}`);
  process.exit(1);
}

const table = parseCSV(fs.readFileSync(csvPath, 'utf-8').replace(/^\uFEFF/, ''));
const header = table[0].map((h) => h.trim());
const col = Object.fromEntries(header.map((h, i) => [h, i]));
for (const need of ['name', 'status', 'lat', 'lng']) {
  if (!(need in col)) {
    console.error(`[import] Kolom wajib "${need}" tidak ada di CSV. Header: ${header.join(', ')}`);
    process.exit(1);
  }
}

const withCoords = [];
const noCoords = [];
const stats = { total: 0, skippedType: 0, skippedName: 0, skippedForeign: 0 };

for (let i = 1; i < table.length; i++) {
  const r = table[i];
  if (!r || r.length < header.length || r.every((x) => x === '')) continue;
  stats.total++;

  const name = clean(r[col.name]) || clean(r[col.name_en]);
  if (!name) { stats.skippedName++; continue; }

  const type = mapType(r[col.status], name);
  if (!type) { stats.skippedType++; continue; } // mis. "Future Church"

  const lat = parseFloat(r[col.lat]);
  const lng = parseFloat(r[col.lng]);

  const rec = {
    name,
    type,
    address: clean(r[col.address]),
    city: clean(r[col.city]),
    province: mapProvince(r[col.province]),
    diocese: mapDiocese(r[col.diocese]),
    phone: null,
    email: null,
    website: null,
    misa: null,
    source: clean(r[col.source]) || 'gabungan',
    source_url: clean(r[col.url]),
  };

  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    // Buang titik di negara tetangga (Timor-Leste) tanpa keuskupan Indonesia.
    if (isNonIndonesia({ lat, lng, diocese: rec.diocese })) { stats.skippedForeign++; continue; }
    withCoords.push({ ...rec, lat, lng });
  } else {
    noCoords.push(rec);
  }
}

// ---------- Ringkasan tipe ----------
const typeTally = {};
for (const r of [...withCoords, ...noCoords]) typeTally[r.type] = (typeTally[r.type] || 0) + 1;

console.log(`[import] Sumber   : ${path.relative(process.cwd(), csvPath)}`);
console.log(`[import] Database : ${DB_PATH}`);
console.log(`[import] Baris data: ${stats.total}`);
console.log(`[import] Dengan koordinat: ${withCoords.length} | Tanpa koordinat (-> antrian): ${noCoords.length}`);
console.log(`[import] Dilewati: ${stats.skippedName} tanpa nama, ${stats.skippedType} tipe non-gereja (mis. Future Church), ${stats.skippedForeign} di luar Indonesia (Timor-Leste)`);
console.log('[import] Sebaran tipe:', Object.entries(typeTally).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join('  '));

if (dryRun) {
  console.log('[import] --dry-run: tidak ada yang ditulis ke database.');
  process.exit(0);
}

// ---------- Tulis ke DB ----------
ensureZiarahType(db); // pastikan skema menerima tipe 'Ziarah'

const up = { added: 0, updated: 0, skipped: 0 };
db.transaction(() => {
  for (const row of withCoords) {
    const res = upsertLocation(row);
    if (res.added) up.added++;
    else if (res.updated) up.updated++;
    else up.skipped++;
  }
})();

const q = addToQueue(noCoords);

const totalActive = db.prepare('SELECT COUNT(*) AS n FROM locations WHERE is_active = 1').get().n;

console.log('==============================');
console.log(`[import] Lokasi  -> baru: ${up.added}, update: ${up.updated}, dilewati: ${up.skipped}`);
console.log(`[import] Antrian -> baru: ${q.added}, digabung: ${q.merged}, sudah di peta: ${q.located}, dilewati: ${q.skipped}`);
console.log(`[import] Total lokasi aktif sekarang: ${totalActive}`);
console.log('[import] Selesai.');
