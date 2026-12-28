/**
 * Migrasi idempotent: menambahkan tipe 'Ziarah' (Gua Maria / tempat ziarah)
 * ke CHECK constraint pada tabel `locations` dan `location_queue`.
 *
 * SQLite tidak bisa mengubah CHECK lewat ALTER TABLE, jadi tabel dibangun ulang
 * (prosedur 12 langkah resmi SQLite): rename -> CREATE ulang -> copy -> drop,
 * lalu index & trigger dibuat lagi. Data, id, index, dan trigger dipertahankan.
 *
 * Aman dijalankan berkali-kali: kalau 'Ziarah' sudah ada di DDL, tidak melakukan
 * apa pun. Dipakai otomatis oleh scripts/import-gabungan.js, atau manual:
 *   node scripts/migrate-add-ziarah.js
 */

const OLD = "'Kapel', 'Biara')";
const NEW = "'Kapel', 'Biara', 'Ziarah')";

/**
 * Bangun ulang satu tabel dengan CHECK type yang sudah menyertakan 'Ziarah'.
 *
 * Tabel baru dibuat memakai nama sementara lalu di-rename ke nama asli — tabel
 * asli TIDAK pernah di-rename. Ini penting: dengan legacy_alter_table OFF,
 * me-rename `locations` akan otomatis menulis ulang body trigger dan foreign key
 * `location_queue` agar menunjuk nama sementara (lalu rusak saat di-drop). Dengan
 * pendekatan ini + legacy_alter_table ON, tidak ada referensi lain yang disentuh.
 */
function rebuildTable(db, table) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
    .get(table);
  if (!row || !row.sql) return false;
  if (row.sql.includes("'Ziarah'")) return false; // sudah termigrasi
  if (!row.sql.includes(OLD)) {
    throw new Error(`Tidak menemukan pola CHECK pada tabel ${table}; migrasi dibatalkan agar aman.`);
  }

  const tmp = `${table}__mig_new`;
  const newDdl = row.sql
    .replace(OLD, NEW)
    .replace(new RegExp(`(CREATE TABLE (?:IF NOT EXISTS )?)${table}\\b`), `$1${tmp}`);

  // Simpan DDL index & trigger milik tabel ini sebelum di-drop (ikut terhapus).
  const deps = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL",
    )
    .all(table);

  db.exec(newDdl);                                       // buat tabel bernama sementara
  db.exec(`INSERT INTO ${tmp} SELECT * FROM ${table};`); // salin semua baris (termasuk id)
  db.exec(`DROP TABLE ${table};`);                       // buang tabel lama + index/trigger-nya
  db.exec(`ALTER TABLE ${tmp} RENAME TO ${table};`);     // kembalikan ke nama asli
  for (const d of deps) db.exec(d.sql + ';');            // buat lagi index & trigger
  return true;
}

/** Pastikan kedua tabel menerima tipe 'Ziarah'. Mengembalikan true bila ada perubahan. */
function ensureZiarahType(db) {
  // Pragma ini wajib di luar transaksi. legacy_alter_table ON mencegah SQLite
  // menulis ulang referensi di objek lain saat rename tabel sementara.
  const fk = db.pragma('foreign_keys', { simple: true });
  const legacy = db.pragma('legacy_alter_table', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  let changed = false;
  try {
    db.transaction(() => {
      if (rebuildTable(db, 'locations')) changed = true;
      if (rebuildTable(db, 'location_queue')) changed = true;
    })();
    const problems = db.pragma('foreign_key_check');
    if (problems.length) throw new Error('foreign_key_check gagal setelah migrasi: ' + JSON.stringify(problems));
  } finally {
    db.pragma(`legacy_alter_table = ${legacy ? 'ON' : 'OFF'}`);
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`);
  }
  return changed;
}

module.exports = { ensureZiarahType };

// Jalankan langsung dari command line.
if (require.main === module) {
  const { getDb, initSchema } = require('../db/db');
  initSchema();
  const db = getDb();
  const changed = ensureZiarahType(db);
  console.log(changed
    ? "[migrate] Tipe 'Ziarah' ditambahkan ke locations & location_queue."
    : "[migrate] Tidak ada perubahan (tipe 'Ziarah' sudah ada).");
}
