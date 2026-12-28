/**
 * Filter geografis: deteksi titik yang berada di Timor-Leste (negara tetangga),
 * supaya data non-Indonesia tidak ikut masuk peta.
 *
 * Memakai batas wilayah Timor-Leste (data/timor-leste.geojson, termasuk enclave
 * Oecusse) dengan uji titik-dalam-poligon (ray casting). Karena poligonnya
 * disederhanakan, beberapa gereja perbatasan Indonesia (Keuskupan Atambua) bisa
 * ikut terdeteksi di dalamnya; karena itu pemanggil sebaiknya hanya membuang
 * titik yang ADA di dalam poligon DAN tidak punya keuskupan Indonesia
 * (lihat isNonIndonesia) — gereja GCatholic Indonesia selalu punya diocese,
 * sedangkan titik Timor-Leste berasal dari OSM tanpa diocese.
 */

const fs = require('fs');
const path = require('path');

const geo = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'timor-leste.geojson'), 'utf-8'),
);
const geom = (geo.features ? geo.features[0] : geo).geometry;
const POLYGONS = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];

// Garis pantai poligon negara tersederhanakan, sehingga gereja Timor-Leste yang
// persis di tepi pantai bisa jatuh sedikit di luar poligon. Dua kotak pelengkap:
//   - OECUSSE_BBOX     : enclave Oecusse (pantai utaranya lolos dari poligon).
//   - TL_MAINLAND_BBOX : seluruh daratan utama Timor-Leste + pulau Atauro,
//                        yaitu sebelah TIMUR perbatasan Timor Barat (lng >= 125.0).
// Kedua kotak AMAN karena selalu dipakai bersama syarat "tanpa keuskupan"
// (lihat isNonIndonesia): gereja Indonesia (Kupang/Atambua) punya keuskupan
// sehingga tidak terbuang. Kotak daratan juga tidak menyentuh wilayah Indonesia:
// Timor Barat ada di lng < 125.0; Alor di lng < 125.1 & lat sudah di luar jalur
// (zona lng 124.9-125.5 / lat -8.1..-8.7 terbukti kosong); dan pulau Wetar/Kisar
// ada di sebelah utara latMax (-8.1).
const OECUSSE_BBOX = { lngMin: 123.95, lngMax: 124.48, latMin: -9.48, latMax: -9.13 };
const TL_MAINLAND_BBOX = { lngMin: 125.0, lngMax: 127.4, latMin: -9.55, latMax: -8.1 };

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

/** Apakah koordinat (lat,lng) berada di dalam wilayah Timor-Leste? */
function isInTimorLeste(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  for (const b of [OECUSSE_BBOX, TL_MAINLAND_BBOX]) {
    if (lng >= b.lngMin && lng <= b.lngMax && lat >= b.latMin && lat <= b.latMax) return true;
  }
  for (const poly of POLYGONS) {
    if (pointInRing(lng, lat, poly[0])) return true; // poly[0] = cincin luar
  }
  return false;
}

/**
 * Apakah baris ini sebaiknya dibuang sebagai non-Indonesia?
 * Benar bila titiknya di Timor-Leste DAN tanpa keuskupan Indonesia (diocese
 * kosong/null). Gereja perbatasan Indonesia (punya diocese) tetap dipertahankan.
 */
function isNonIndonesia({ lat, lng, diocese }) {
  return isInTimorLeste(lat, lng) && !(diocese && String(diocese).trim());
}

module.exports = { isInTimorLeste, isNonIndonesia };
