# Peta Paroki v2.0 - Katolik Indonesia

Aplikasi web Node.js + Express + SQLite untuk menampilkan peta interaktif Paroki, Stasi, Katedral, Seminari, Kapel, Biara, dan Sekolah Katolik di seluruh Indonesia.

## Fitur v2

- 🗺️ Peta interaktif Leaflet dengan 6 pilihan basemap
- 💾 **Database SQLite** (bukan lagi JSON) — cepat, portable, mendukung ribuan record
- 🔍 **Radius search 1-100 km** dari lokasi user (menggunakan Haversine di SQL)
- 🌐 Filter per provinsi, keuskupan, atau tipe
- 🔐 **Admin panel** dengan login + CRUD (Create, Read, Update, Delete/soft-delete)
- 📥 **Skrip scraper** untuk 3 sumber data: jadwalmisa.id, ekatolik.com, imankatolik.or.id
- 🗺️ Map picker untuk memilih koordinat saat menambah lokasi
- 🌏 Reverse geocoding via Nominatim (klik "Cari via Alamat")
- 🔒 Password admin di-hash bcrypt, session cookie httpOnly, rate-limit login
- 🌗 Dark mode otomatis, responsive mobile

## Struktur Proyek

```
peta-paroki/
├── server.js              # Express server utama
├── package.json
├── .htaccess              # Konfigurasi Hostinger/Apache
├── .env.example
├── data/
│   └── locations.json     # (Legacy - v1)
├── db/
│   ├── schema.sql         # SQLite schema
│   ├── db.js              # DB singleton + haversine SQL fn
│   ├── init.js            # Init schema + user admin
│   ├── seed.js            # Seeder awal
│   ├── seed-data.json     # 84 lokasi utama kurasi manual
│   └── peta-paroki.sqlite # (auto-generated)
├── middleware/
│   └── auth.js
├── routes/
│   ├── api.js             # /api/*
│   └── admin.js           # /admin login, /me, /change-password
├── scripts/
│   ├── lib/scraper-common.js
│   ├── scrape-jadwalmisa.js
│   ├── scrape-ekatolik.js
│   ├── scrape-imankatolik.js
│   └── README-scraping.md
└── public/
    ├── index.html         # Halaman peta publik
    ├── css/styles.css
    ├── js/app.js
    ├── vendor/leaflet/    # Library Leaflet
    └── admin/
        ├── login.html
        ├── index.html     # Dashboard
        ├── edit.html      # Form CRUD
        ├── css/admin.css
        └── js/{admin,edit}.js
```

## Instalasi & Setup Lokal

```bash
# 1. Install dependencies
npm install

# 2. Init database + buat user admin
npm run db:init

# 3. Muat data awal (~84 lokasi kurasi manual)
npm run db:seed

# 4. Jalankan server
npm start
# atau dengan auto-reload:
npm run dev

# 5. Akses:
# Peta publik:  http://localhost:3000
# Admin panel:  http://localhost:3000/admin
```

**Kredensial admin default:**
- Username: `admin`
- Password: `admin123`
- ⚠️ **SEGERA UBAH** setelah login pertama (menu 🔒 Password di dashboard).

## API Endpoints

### Publik

| Method | Path                              | Deskripsi                                            |
|--------|-----------------------------------|------------------------------------------------------|
| GET    | `/api/meta`                       | Statistik + daftar provinsi & keuskupan              |
| GET    | `/api/locations`                  | List lokasi. Query: `q, type, province, diocese, city, limit, offset` |
| GET    | `/api/locations/:id`              | Detail satu lokasi                                   |
| GET    | `/api/locations/nearby`           | Radius search. Query: `lat, lng, radius (km), type?` |
| GET    | `/health`                         | Health check                                         |

Contoh:
```
GET /api/locations/nearby?lat=-6.1697&lng=106.8347&radius=25
```

### Admin (butuh login)

| Method | Path                          | Deskripsi                          |
|--------|-------------------------------|-------------------------------------|
| POST   | `/admin/login`                | `{username, password}`             |
| POST   | `/admin/logout`               |                                     |
| GET    | `/admin/me`                   | Info user                          |
| POST   | `/admin/change-password`      | `{oldPassword, newPassword}`       |
| POST   | `/api/locations`              | Tambah lokasi                      |
| PUT    | `/api/locations/:id`          | Update lokasi                      |
| DELETE | `/api/locations/:id`          | Soft delete (`?soft=false` untuk hard) |

## Scraping Data Tambahan

Aplikasi datang dengan **84 lokasi utama kurasi manual**. Untuk memperluas ke ribuan paroki di seluruh Indonesia, gunakan skrip scraper.

📄 Baca [scripts/README-scraping.md](scripts/README-scraping.md) untuk detail.

Ringkasan:
```bash
# Scrape dari jadwalmisa.id (batasi 10 dulu untuk uji)
node scripts/scrape-jadwalmisa.js --limit=10

# Setelah oke, jalankan penuh
node scripts/scrape-jadwalmisa.js

# Sumber lain
node scripts/scrape-ekatolik.js
node scripts/scrape-imankatolik.js
```

**⚠️ Penting:** Skrip scraper berisi *selector CSS placeholder* karena struktur HTML setiap situs bisa berubah. Anda perlu mengunjungi situs sumber, inspect halaman, dan sesuaikan selector di file scraper agar sesuai. Lihat komentar `TODO:` di setiap file.

## Import Data Gabungan (CSV)

Untuk mengisi database langsung dengan dataset besar gereja Katolik se-Indonesia
(gabungan sumber GCatholic + OpenStreetMap), tersedia file
[`data/gereja-katolik-gabungan.csv`](data/gereja-katolik-gabungan.csv) (~2.500 baris)
dan importer khusus:

```bash
npm run import:gabungan              # import dari file default di data/
npm run import:gabungan -- --dry-run # lihat ringkasan dulu, tanpa menulis DB
npm run import:gabungan -- lain.csv  # import dari file CSV lain
```

- Kolom `status` dipetakan ke tipe lokasi; shrine/tempat ziarah → tipe baru
  **`Ziarah`** (Gua Maria, warna teal di peta).
- Baris **dengan koordinat** masuk ke peta (dedup otomatis, hanya mengisi field
  kosong sehingga editan admin tidak tertimpa); baris **tanpa koordinat** masuk ke
  antrian `/admin/antrian` untuk ditentukan titiknya.
- Importer otomatis menjalankan migrasi `migrate:ziarah` untuk database lama yang
  belum mengenal tipe `Ziarah`. Bisa juga dijalankan manual: `npm run migrate:ziarah`.
- **Hanya Indonesia:** titik di negara tetangga **Timor-Leste** (termasuk enclave
  Oecusse & pulau Atauro) otomatis dilewati. Deteksinya memakai batas wilayah
  [`data/timor-leste.geojson`](data/timor-leste.geojson) (Natural Earth 10m) plus
  pengaman "tanpa keuskupan" di `scripts/lib/geo-filter.js`, sehingga gereja
  perbatasan Indonesia (Keuskupan Atambua/Kupang) tetap aman.

Kalau database lanjut sudah terlanjur memuat data Timor-Leste, bersihkan dengan:

```bash
npm run data:clean-foreign -- --dry-run   # lihat yang akan dihapus
npm run data:clean-foreign                # hapus
```

## Deploy ke Hostinger Business Web Hosting

### Ringkasan Langkah

1. **Kompres proyek** jadi ZIP (tanpa `node_modules` & `db/peta-paroki.sqlite*`)
2. Upload & ekstrak di folder `domains/namadomain.com/public_html`
3. Buka hPanel → **Advanced → Node.js → Create Application**
   - Node.js version: **20.x** (atau terbaru)
   - Application mode: **Production**
   - Application root: folder tempat file diekstrak
   - Application URL: domain/subdomain Anda
   - Startup file: **`server.js`**
4. Klik **Run NPM Install** (butuh ~1-2 menit)
5. Buka terminal SSH atau gunakan File Manager untuk jalankan:
   ```bash
   npm run db:init
   npm run db:seed
   ```
6. Klik **Start Application**

Setelah aktif:
- Peta publik: `https://namadomain.com/`
- Admin: `https://namadomain.com/admin`

### Environment Variables (Hostinger hPanel)

Set di panel Node.js:

| Variable          | Value                     | Wajib? |
|-------------------|---------------------------|--------|
| `NODE_ENV`        | `production`              | ✓      |
| `SESSION_SECRET`  | (random string 32+ chars) | ✓      |
| `ADMIN_USER`      | (username admin awal)     | Optional |
| `ADMIN_PASS`      | (password admin awal)     | Optional |
| `DB_PATH`         | (path absolut ke .sqlite) | Optional |

`PORT` otomatis di-set oleh Hostinger.

### Persistensi Database

Database SQLite disimpan di `db/peta-paroki.sqlite`. Pastikan folder `db/` **writable** oleh proses Node. Di Hostinger biasanya sudah OK secara default.

> ⚠️ **Penting untuk auto-deploy (Hostinger Git / struktur `hbuilds/current`):**
> Kalau deploy dilakukan otomatis dari GitHub, setiap deploy membuat folder build
> baru (`hbuilds/versions/<id>` lalu `current` dipindah ke situ). Database **tidak
> boleh** disimpan di dalam folder build, karena akan hilang setiap kali ada push.
> Simpan DB di lokasi **permanen di luar folder build** dan tunjuk lewat env
> `DB_PATH`. Contoh setup produksi saat ini:
> ```
> DB_PATH = /home/<user>/data/peta-paroki.sqlite
> ```
> Set `DB_PATH` di hPanel → Advanced → Node.js → Environment Variables.

Untuk **backup database**, cukup download file `.sqlite` via File Manager atau SSH:
```bash
scp -P 65002 user@server.hostinger.com:~/data/peta-paroki.sqlite ./backup.sqlite
```

## Perawatan

### Backup & Restore

```bash
# Backup: cukup copy file .sqlite
cp db/peta-paroki.sqlite db/backup-$(date +%Y%m%d).sqlite

# Restore: replace file .sqlite (server harus stopped/restart)
cp db/backup-20260929.sqlite db/peta-paroki.sqlite
```

### Update Data di Live (Produksi)

Kode (tampilan, script) ter-deploy otomatis dari GitHub `main`, tapi **data**
(impor CSV, migrasi, pembersihan) harus dijalankan **manual lewat SSH** karena
tidak otomatis. Database sudah permanen di `DB_PATH` sehingga aman di-update
kapan pun tanpa terhapus oleh deploy.

Langkah di terminal SSH Hostinger (hPanel → Advanced → SSH Access → Browser terminal):

```bash
# 1. Masuk ke folder app yang aktif + pakai Node yang sama dengan app (v24)
cd ~/domains/<domain>/hbuilds/current/nodejs
export PATH=/opt/alt/alt-nodejs24/root/bin:$PATH
export DB_PATH=/home/<user>/data/peta-paroki.sqlite

# 2. (sekali) pastikan lingkungan siap
node -v                                             # harus v24.x
node -e "require('better-sqlite3'); console.log('ok')"

# 3. Backup database dulu (wajib)
cp "$DB_PATH" ~/data/peta-paroki.backup-$(date +%Y%m%d-%H%M).sqlite

# 4. Migrasi + impor + bersihkan non-Indonesia
npm run migrate:ziarah          # idempoten, aman diulang
npm run import:gabungan         # upsert: hanya nambah & isi field kosong (editan admin aman)
npm run data:clean-foreign      # buang titik Timor-Leste bila ada

# 5. Verifikasi + restart app (Passenger)
curl -s https://<domain>/health ; echo            # cek jumlah "locations"
mkdir -p tmp && touch tmp/restart.txt
```

Catatan:
- Impor **tidak menghapus** data lama / editan admin — hanya menambah & mengisi
  field yang masih kosong (lihat `upsertLocation`).
- `export DB_PATH=...` menunjuk ke DB produksi yang permanen. **Tanpa** ini,
  script akan menulis ke `db/peta-paroki.sqlite` di folder build (ephemeral) dan
  tidak berpengaruh ke website.
- `tmp/restart.txt` memicu Passenger me-restart app pada request berikutnya.

### Reset Database

```bash
npm run db:reset   # hapus semua + init ulang + seed ulang
```

### Ubah Password Admin

Lewat UI: login → klik 🔒 Password di header.

Lewat CLI:
```bash
node -e "
const bcrypt = require('bcryptjs');
const {getDb} = require('./db/db');
getDb().prepare('UPDATE users SET password_hash = ? WHERE username = ?')
  .run(bcrypt.hashSync('password_baru', 10), 'admin');
console.log('OK');
"
```

## Troubleshooting

**❌ `better-sqlite3` install error di Hostinger**
- Butuh Node ≥ 20 (better-sqlite3 v12 punya prebuilt binary untuk Node 20–26, jadi tidak perlu Python/build tools). Cek versi Node di panel.
- Jika gagal, coba `npm rebuild better-sqlite3` di SSH.

**❌ Radius search return 0**
- Cek DB tidak kosong: `curl /health` harus tampilkan `locations > 0`
- Cek koordinat lat/lng valid

**❌ Admin login: "Too many attempts"**
- Rate-limit 5 percobaan / 15 menit. Tunggu atau restart server.

**❌ Peta tidak tampil di production**
- Cek `NODE_ENV=production` dan HTTPS aktif (tile server perlu HTTPS)

## Tech Stack

- **Backend:** Node.js 20+, Express 4, better-sqlite3, bcryptjs, express-session
- **Frontend:** Vanilla JS, Leaflet 1.9.4 + Leaflet.markercluster 1.5.3 (clustering marker)
- **DB:** SQLite (WAL mode, custom `haversine()` SQL function)
- **Scraping:** node-fetch, cheerio

## Lisensi

MIT
