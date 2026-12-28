/**
 * Hapus lokasi non-Indonesia (Timor-Leste) yang sudah terlanjur masuk database.
 *
 * Membuang baris `locations` yang berada di dalam wilayah Timor-Leste DAN tanpa
 * keuskupan Indonesia (lihat scripts/lib/geo-filter.js). Gereja perbatasan
 * Indonesia (Keuskupan Atambua) tetap aman karena punya diocese.
 *
 * Jalankan:
 *   npm run data:clean-foreign -- --dry-run   # lihat apa yang akan dihapus
 *   npm run data:clean-foreign                # hapus
 */

const { getDb, initSchema } = require('../db/db');
const { isNonIndonesia } = require('./lib/geo-filter');

const dryRun = process.argv.includes('--dry-run');

initSchema();
const db = getDb();

const rows = db.prepare('SELECT id, name, diocese, lat, lng FROM locations').all();
const targets = rows.filter(isNonIndonesia);

console.log(`[clean] Total lokasi      : ${rows.length}`);
console.log(`[clean] Terdeteksi di luar Indonesia (Timor-Leste): ${targets.length}`);
for (const t of targets.slice(0, 10)) console.log(`   - ${t.name} (${t.lat.toFixed(3)}, ${t.lng.toFixed(3)})`);
if (targets.length > 10) console.log(`   ... dan ${targets.length - 10} lainnya`);

if (dryRun) {
  console.log('[clean] --dry-run: tidak ada yang dihapus.');
  process.exit(0);
}

if (targets.length === 0) {
  console.log('[clean] Tidak ada yang perlu dihapus.');
  process.exit(0);
}

const del = db.prepare('DELETE FROM locations WHERE id = ?');
const delQueue = db.prepare('UPDATE location_queue SET location_id = NULL WHERE location_id = ?');
const tx = db.transaction((ids) => {
  for (const id of ids) {
    delQueue.run(id); // lepas referensi antrian sebelum hapus
    del.run(id);
  }
});
tx(targets.map((t) => t.id));

const totalNow = db.prepare('SELECT COUNT(*) AS n FROM locations WHERE is_active = 1').get().n;
console.log(`[clean] Dihapus: ${targets.length}`);
console.log(`[clean] Total lokasi aktif sekarang: ${totalNow}`);
console.log('[clean] Selesai.');
