# SIMS - Smart Inventory Management System (SKF4243)

## Cara jalankan (laptop)
1. Pasang Node.js versi 22.13 atau lebih baru (nodejs.org).
2. Extract zip, buka terminal dalam folder `sims`.
3. Taip `node server.js` (tak perlu npm install).
4. Buka http://localhost:3000
5. Kali pertama: cipta akaun owner (kata laluan sekurang-kurangnya 8 aksara). Biarkan "Load sample data" bertanda untuk demo.

Ujian: `node --test` (12 test case, TC01-TC12).
Demo IoT: salin device key di menu Devices, kemudian `node simulate-device.js <key>`.

## Padanan dengan Project Plan
| Keperluan | Dalam sistem |
|---|---|
| Login dan peranan (WBS 4.1) | Owner dan Staff |
| Dashboard (WBS 4.1) | Ringkasan stok, amaran understock/overstock |
| Produk dan supplier (WBS 4.2) | Tambah, edit, arkib, carian |
| Stock in / stock out (WBS 4.3) | Jualan atau rosak/lain-lain, sejarah, scanner barcode USB |
| Reports (WBS 4.4) | Sales, fast/slow-moving, stock value, CSV |
| Auto-ID, RFID, RTLS, WSN | Barcode pada skrin Stock; API bacaan peranti + simulator |
| SQL (4.5) | SQLite, reka bentuk dalam schema.sql |
| Security (7) | Salted hash, peranan, validasi input, kunci selepas 5 cubaan, log aktiviti, backup |

## Andaian dan had prototaip
- "Fast-moving" = purata jualan 1 unit atau lebih sehari dalam tempoh dipilih.
- RFID/RTLS/WSN disimulasikan. Kod firmware ESP32 tidak disertakan. Bacaan RFID direkod sahaja, tidak mengubah kuantiti stok.
- Data contoh adalah rekaan.
- Sesi login hilang apabila server dimulakan semula.
- HTTPS perlu disediakan oleh hosting (set `HTTPS=1`, `HOST=0.0.0.0`). Cipta akaun owner sebaik sahaja sistem dihoskan.
- Backup: menu Users > Download database backup. Restore: hentikan server, padam `data/sims.db`, salin fail backup ke situ dengan nama `sims.db`.
- Sebelum push ke GitHub: repo private, hidupkan 2FA. Folder `data/` sudah dikecualikan.

## Hos di Render (demo, pelan percuma)
1. Upload isi folder `sims` ke repo GitHub private.
2. Render: New > Web Service > sambung repo. Build: `npm install`. Start: `node server.js`.
3. Environment variables:

| Nama | Nilai |
|---|---|
| HOST | 0.0.0.0 |
| HTTPS | 1 |
| OWNER_USERNAME | nama pengguna pilihan |
| OWNER_PASSWORD | kata laluan sendiri, sekurang-kurangnya 8 aksara |
| SAMPLE_DATA | 1 |

4. Deploy. Owner dan data contoh dicipta semula setiap kali data reset. Akaun staff dan rekod yang ditambah tetap hilang.
