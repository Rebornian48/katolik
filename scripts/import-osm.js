/**
 * Import lokasi Katolik dari file JSON hasil Overpass API (OpenStreetMap).
 *
 * Berbeda dari scraper lain, setiap fitur OSM sudah membawa koordinat (node
 * punya lat/lon; way & relation punya `center` bila query memakai `out center`),
 * jadi TIDAK perlu geocoding Nominatim dan tidak ada yang masuk antrian.
 *
 * Cara mengambil datanya (jalankan di https://overpass-turbo.eu atau curl):
 *
 *   [out:json][timeout:180];
 *   area["ISO3166-1"="ID"][admin_level=2]->.id;
 *   (
 *     nwr["amenity"="place_of_worship"]["denomination"~"catholic"](area.id);
 *     nwr["amenity"="place_of_worship"]["religion"="christian"]
 *        ["name"~"[Kk]atolik|[Kk]atholik|[Kk]hatolik|Paroki|Stasi|Katedral|Kapel|Kapela"](area.id);
 *   );
 *   out center tags;
 *
 * Simpan hasilnya ke sebuah file, lalu:
 *
 *   node scripts/import-osm.js data/osm-katolik.geojson --dry-run   # lihat tally, tanpa menulis DB
 *   node scripts/import-osm.js data/osm-katolik.geojson             # impor beneran
 *   node scripts/import-osm.js data/osm-katolik.geojson --limit=50  # uji 50 fitur pertama
 *
 * Menerima dua format: Overpass JSON (field "elements") dan GeoJSON hasil
 * overpass-turbo "Export > data > GeoJSON" (field "features").
 *
 * Impor bersifat idempoten: setiap baris dapat `source_url` OSM, dan
 * `upsertLocation` mendedup berdasarkan source_url / nama+koordinat / kemiripan
 * nama dalam ~1 km. Nilai hasil edit admin tidak tertimpa (hanya field kosong
 * yang diisi).
 */

const fs = require('fs');
const path = require('path');
const {
  parseArgs, cleanAddress, guessType, upsertLocation, isSameChurch,
  logScrapeStart, logScrapeFinish, db,
} = require('./lib/scraper-common');

const SOURCE = 'openstreetmap';

// ---------------------------------------------------------------------------
// Filter: gereja NON-Katolik yang di OSM keliru diberi denomination=catholic.
// Dikenali dari nama (lebih andal daripada tag denomination yang sering salah).
// Daftar ini bisa ditambah bila ketemu kasus baru.
// ---------------------------------------------------------------------------
const NON_CATHOLIC = new RegExp(
  '\\b(' + [
    'gki', 'gkj', 'gke', 'gkii', 'gpib', 'gpdi', 'gbi', 'gsja', 'gmim', 'gpm',
    'gmit', 'hkbp', 'hki', 'gkpi', 'gkps', 'gbkp', 'gky', 'gpdi', 'gpsi',
    'huria', 'pantekosta', 'pentakosta', 'pentekosta', 'bethel', 'bethany',
    'bethani', 'pniel', 'advent', 'methodis', 'mennonite', 'baptis',
    'kingmi', 'kemah injil', 'kristen', 'yesus sejati', 'pantekosta',
  ].join('|') + ')\\b',
  'i',
);

// ---------------------------------------------------------------------------
// Klasifikasi tipe. Memakai guessType() bawaan sebagai fallback, tapi menambah
// aturan untuk gua Maria / taman doa / rumah retret / pastoran / biara yang
// kalau tidak ditangani akan salah jatuh ke "Paroki".
// Catatan: schema tak punya tipe "devosi", jadi gua Maria / taman doa dipetakan
// ke "Kapel" (paling mendekati).
// ---------------------------------------------------------------------------
function classifyType(tags) {
  const name = tags.name || '';
  const t = name.toLowerCase();
  const building = (tags.building || '').toLowerCase();
  const pow = (tags.place_of_worship || '').toLowerCase();

  if (/kat[h]?edral|cathedral|catedral/.test(t) || building === 'cathedral') return 'Katedral';
  if (/\bseminari\b|seminary|seminarium/.test(t)) return 'Seminari';
  if (/\b(biara|pertapaan|susteran|frateran|bruderan|novisiat|kesusteran)\b/.test(t)
      || /rumah retret|rumah doa|pastoran|komunitas religius/.test(t)) return 'Biara';
  if (pow === 'lourdes_grotto'
      || /\b(gua|goa)\s+maria\b|taman doa|gua bunda|gua kerahiman/.test(t)) return 'Kapel';
  if (/\bkapel\b|\bkapela\b|\bchapel\b/.test(t) || building === 'chapel') return 'Kapel';
  if (/\bstasi\b/.test(t)) return 'Stasi';
  return guessType(name); // Paroki untuk sisanya
}

// ---------------------------------------------------------------------------
// GeoJSON (ekspor overpass-turbo "Export > data > GeoJSON") -> bentuk elemen
// Overpass {type,id,lat,lon,tags} supaya normalize() tak perlu diubah.
// ---------------------------------------------------------------------------
function flattenCoords(c, out = []) {
  if (typeof c[0] === 'number') out.push(c);
  else for (const x of c) flattenCoords(x, out);
  return out;
}

function geojsonToElements(features) {
  return features.map((f) => {
    const props = f.properties || {};
    const ref = String(f.id || props['@id'] || '');
    const [type, id] = ref.includes('/') ? ref.split('/') : ['node', ref];

    const g = f.geometry || {};
    let lat, lon;
    if (Array.isArray(g.coordinates)) {
      if (g.type === 'Point') [lon, lat] = g.coordinates;
      else {
        // way/relation tanpa center: pakai rata-rata semua titik sebagai pusat
        const pts = flattenCoords(g.coordinates);
        lon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        lat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      }
    }

    const tags = {};
    for (const [k, v] of Object.entries(props)) if (!k.startsWith('@')) tags[k] = v;
    return { type, id, lat, lon, tags };
  });
}

// ---------------------------------------------------------------------------
// Normalisasi satu elemen OSM menjadi baris DB, atau {drop: alasan}.
// ---------------------------------------------------------------------------
function normalize(el) {
  const tags = el.tags || {};

  const lat = el.lat != null ? el.lat : el.center && el.center.lat;
  const lng = el.lon != null ? el.lon : el.center && el.center.lon;
  if (lat == null || lng == null) return { drop: 'noCoord' };

  const name = (tags.name || '').trim();
  if (!name) return { drop: 'noName' };
  if (NON_CATHOLIC.test(name)) return { drop: 'nonCatholic' };

  // Alamat: utamakan addr:full, kalau tidak ada rangkai dari komponen.
  const addrParts = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean);
  const address = cleanAddress(tags['addr:full'] || addrParts.join(' ')) || null;

  // Jadwal misa: hanya service_times (opening_hours bukan jadwal misa).
  const misa = tags.service_times || null;

  const phone = tags.phone || tags['contact:phone'] || tags.mobile || null;
  const website = tags.website || tags['contact:website'] || null;
  const email = tags.email || tags['contact:email'] || null;

  return {
    name,
    type: classifyType(tags),
    address,
    city: tags['addr:city'] || null,
    province: tags['addr:province'] || null,
    diocese: null, // OSM tidak punya info keuskupan
    lat: parseFloat(lat),
    lng: parseFloat(lng),
    phone,
    email,
    website,
    misa,
    source: SOURCE,
    source_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
  };
}

// ---------------------------------------------------------------------------
// Dry-run: hitung berapa duplikat dalam file sendiri (klaster nama mirip ≤1 km)
// dan berapa yang (kemungkinan) sudah ada di DB. Tidak menulis apa pun.
// ---------------------------------------------------------------------------
const bbox = db.prepare(
  'SELECT name, city, lat, lng, type FROM locations WHERE is_active = 1 '
  + 'AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?',
);
const distKm = (a, b) =>
  Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));

function existsInDb(row) {
  const d = 0.01; // ~1.1 km
  return bbox.all(row.lat - d, row.lat + d, row.lng - d, row.lng + d)
    .some((r) => distKm(row, r) <= 1 && (r.name === row.name || isSameChurch(row, r)));
}

function dryRun(rows, dropped) {
  const byType = {};
  let withMisa = 0, withAddr = 0, withContact = 0, dupInFile = 0, inDb = 0;
  const seen = [];

  for (const r of rows) {
    byType[r.type] = (byType[r.type] || 0) + 1;
    if (r.misa) withMisa++;
    if (r.address || r.city) withAddr++;
    if (r.phone || r.email || r.website) withContact++;

    const dup = seen.find((s) => distKm(r, s) <= 1 && (s.name === r.name || isSameChurch(r, s)));
    if (dup) dupInFile++; else seen.push(r);
    if (existsInDb(r)) inDb++;
  }

  const pad = (s, n) => String(s).padEnd(n);
  console.log('\n===== DRY RUN (tidak ada yang ditulis ke database) =====');
  console.log(`Total elemen OSM dibaca : ${rows.length + Object.values(dropped).reduce((a, b) => a + b, 0)}`);
  console.log('\nDibuang sebelum impor:');
  console.log(`  tanpa koordinat      : ${dropped.noCoord}`);
  console.log(`  tanpa nama           : ${dropped.noName}`);
  console.log(`  non-Katolik (nama)   : ${dropped.nonCatholic}`);
  console.log(`\nLolos filter           : ${rows.length}`);
  console.log('\nPer tipe (hasil klasifikasi):');
  Object.entries(byType).sort((a, b) => b[1] - a[1])
    .forEach(([t, n]) => console.log(`  ${pad(t, 10)} : ${n}`));
  console.log('\nKelengkapan field:');
  console.log(`  punya jadwal misa    : ${withMisa}`);
  console.log(`  punya alamat/kota    : ${withAddr}`);
  console.log(`  punya kontak         : ${withContact}`);
  console.log(`  tanpa keuskupan      : ${rows.length} (OSM tidak punya info ini)`);
  console.log('\nDuplikat (perkiraan):');
  console.log(`  ganda di dalam file  : ${dupInFile} (akan digabung otomatis)`);
  console.log(`  sudah ada di DB      : ${inDb} (akan jadi update, bukan baris baru)`);
  console.log(`\nPerkiraan baris baru   : ~${rows.length - dupInFile - inDb}`);
  console.log('========================================================\n');
}

// ---------------------------------------------------------------------------
function realRun(rows, dropped) {
  const logId = logScrapeStart(SOURCE);
  const stats = { added: 0, updated: 0, skipped: 0 };
  try {
    for (const [i, row] of rows.entries()) {
      const r = upsertLocation(row);
      if (r.added) stats.added++;
      else if (r.updated) stats.updated++;
      else stats.skipped++;
      if ((i + 1) % 50 === 0 || i + 1 === rows.length) {
        console.log(`  [${i + 1}/${rows.length}] added=${stats.added} updated=${stats.updated} skipped=${stats.skipped}`);
      }
    }
    logScrapeFinish(logId, stats);
  } catch (e) {
    logScrapeFinish(logId, stats, e.message);
    throw e;
  }

  console.log('==============================');
  console.log(`Selesai. Added=${stats.added} Updated=${stats.updated} Skipped=${stats.skipped}`);
  const totalDropped = Object.values(dropped).reduce((a, b) => a + b, 0);
  console.log(`Dibuang saat normalisasi: ${totalDropped} `
    + `(tanpa koordinat=${dropped.noCoord}, tanpa nama=${dropped.noName}, non-Katolik=${dropped.nonCatholic})`);
}

// ---------------------------------------------------------------------------
function main() {
  const { limit, dryRun: isDry } = parseArgs();
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Pakai: node scripts/import-osm.js <file-overpass.json> [--dry-run] [--limit=N]');
    process.exit(1);
  }

  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) {
    console.error(`File tidak ditemukan: ${abs}`);
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    console.error(`Gagal membaca JSON: ${e.message}`);
    process.exit(1);
  }

  let elements;
  if (Array.isArray(data)) elements = data;                       // array elemen langsung
  else if (Array.isArray(data.elements)) elements = data.elements; // Overpass JSON
  else if (Array.isArray(data.features)) elements = geojsonToElements(data.features); // GeoJSON
  else {
    console.error('Format tidak dikenali: butuh Overpass JSON (field "elements") atau GeoJSON (field "features").');
    process.exit(1);
  }

  const dropped = { noCoord: 0, noName: 0, nonCatholic: 0 };
  let rows = [];
  for (const el of elements) {
    const r = normalize(el);
    if (r.drop) dropped[r.drop]++;
    else rows.push(r);
  }
  if (limit) rows = rows.slice(0, limit);

  console.log(`File: ${path.relative(process.cwd(), abs)} — ${elements.length} elemen, ${rows.length} lolos filter`
    + (limit ? ` (dibatasi --limit=${limit})` : ''));

  if (isDry) dryRun(rows, dropped);
  else realRun(rows, dropped);
}

main();
