# MiPI — MikroTik API Billing System

**MiPI** adalah sistem billing PPPoE berbasis web yang terhubung langsung ke router **MikroTik RouterOS** melalui **API RouterOS**.

Tidak memerlukan **RADIUS server**, **FreeRADIUS**, **MySQL terpisah**, atau stack billing kompleks lainnya. Semua operasi PPPoE (pool, profile, user, enable/disable) dikelola langsung via API MikroTik dari satu panel web.

---

**By [Saputra Budi](https://github.com/saputrabudi)**  
IT Network & App Development Practitioner — Indonesia

---

## Daftar Isi

- [Fitur](#fitur)
- [Stack Teknologi](#stack-teknologi)
- [Persyaratan](#persyaratan)
- [Instalasi](#instalasi)
- [Menjalankan Aplikasi](#menjalankan-aplikasi)
- [Konfigurasi MikroTik](#konfigurasi-mikrotik)
- [Tutorial Penggunaan](#tutorial-penggunaan)
- [Cron Job — Auto Disable PPPoE](#cron-job--auto-disable-pppoe)
- [Accounting Pendapatan](#accounting-pendapatan)
- [Variabel Environment](#variabel-environment)
- [Struktur Proyek](#struktur-proyek)
- [Troubleshooting](#troubleshooting)
- [Lisensi](#lisensi)

---

## Fitur

| Modul | Keterangan |
|-------|------------|
| **Dashboard** | Ringkasan pool, profile, user, koneksi aktif, log aktivitas |
| **Router** | Multi-router, test koneksi API, monitor traffic real-time, daftar PPPoE connected |
| **IP Pool** | Buat/hapus/sync IP pool ke MikroTik, filter per router, statistik penggunaan pool |
| **PPPoE Profile** | Rate limit, pool, harga (Rp), masa aktif (hari), sync dari MikroTik |
| **PPPoE User** | CRUD user/secret, perpanjang masa aktif, bulk enable/disable/extend/delete |
| **Accounting** | Laporan pendapatan bulanan (chart + tabel) berdasarkan user baru & perpanjangan |
| **Monitoring** | Daftar koneksi PPPoE aktif secara real-time |
| **Cron Job** | Otomatis **disable** user PPPoE saat masa aktif habis + putuskan sesi aktif |

---

## Stack Teknologi

- **Node.js** ≥ 18 + **Express**
- **SQLite** (`better-sqlite3`) — database lokal, tanpa server DB eksternal
- **EJS** + **AdminLTE 3** + **SweetAlert2** + **Chart.js**
- **node-routeros** — komunikasi API MikroTik
- **node-cron** — penjadwalan pengecekan masa aktif
- **PM2** (opsional) — process manager production

---

## Persyaratan

- Node.js **18+** (disarankan LTS)
- npm
- Router MikroTik dengan **API RouterOS** aktif (port 8728 atau 8729 SSL)
- Akses jaringan dari server MiPI ke IP router MikroTik

---

## Instalasi

```bash
git clone https://github.com/saputrabudi/mipi-pppoe-billing.git
cd mipi-pppoe-billing

npm install
```

> Jika `better-sqlite3` gagal load setelah ganti versi Node, jalankan:
> ```bash
> npm run rebuild
> ```

Database SQLite otomatis dibuat di `data/billing.db` saat pertama kali dijalankan.

---

## Menjalankan Aplikasi

### Mode development / manual

```bash
npm start
```

Akses: **http://localhost:3201**

Login default:

| Username | Password |
|----------|----------|
| `admin`  | `admin123` |

> **Penting:** Ganti password admin setelah instalasi pertama.

### Production dengan PM2

```bash
# Install PM2 global (jika belum)
npm install -g pm2

# Sesuaikan path di ecosystem.config.js jika perlu
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

Perintah berguna:

```bash
pm2 restart api_pppoe_mikrotik   # restart aplikasi
pm2 logs api_pppoe_mikrotik      # lihat log
pm2 status                       # status proses
```

> **Jangan** gunakan `pkill -f node` — gunakan `pm2 restart` agar proses lain tidak ikut mati.

---

## Konfigurasi MikroTik

Pastikan service API aktif di router:

```routeros
/ip service enable api
/ip service set api port=8728 disabled=no
```

Untuk koneksi SSL (port 8729):

```routeros
/ip service enable api-ssl
/ip service set api-ssl port=8729 disabled=no
```

Buat user API dengan hak akses PPP dan IP pool. Contoh user dengan group `full`:

```routeros
/user add name=mipi-api password=PasswordKuat123 group=full
```

Pastikan firewall mengizinkan akses dari IP server MiPI ke port API router.

---

## Tutorial Penggunaan

Alur kerja disarankan: **Router → IP Pool → PPPoE Profile → PPPoE User → Accounting**

### 1. Login

1. Buka browser → `http://<IP-SERVER>:3201`
2. Login dengan kredensial admin
3. Anda akan masuk ke **Dashboard**

---

### 2. Tambah Router

Menu: **Router**

1. Klik **Tambah Router**
2. Isi:
   - **Nama / Label** — contoh: `Router Utama`
   - **Host / IP** — contoh: `192.168.88.1`
   - **Port API** — `8728` (atau `8729` jika SSL)
   - **Username & Password** — kredensial API MikroTik
   - Centang **Gunakan SSL** jika port 8729
3. Klik **Test Koneksi** untuk memastikan terhubung
4. Klik **Simpan**

**Fitur tambahan di halaman Router:**

| Tombol | Fungsi |
|--------|--------|
| **Monitor Traffic** | Grafik RX/TX real-time per interface (chart + statistik bps/pps) |
| **PPPoE Connected** | Daftar sesi PPPoE yang sedang online (IP, upload/download, uptime) |
| **Sync / Edit / Hapus** | Kelola daftar router |

---

### 3. Buat IP Pool

Menu: **IP Pool**

1. Pilih **Router** di filter (atau biarkan Semua Router)
2. Klik **Tambah IP Pool**
3. Isi:
   - **Router Tujuan**
   - **Nama Pool** — contoh: `pool-pppoe`
   - **Ranges** — contoh: `10.10.10.2-10.10.10.254`
4. Klik **Buat di MikroTik**

Pool langsung dibuat di router MikroTik dan tersimpan di database MiPI.

> Kolom **Used** menampilkan persentase penggunaan pool (hijau ≤60%, kuning 61–80%, merah ≥81%).

---

### 4. Buat PPPoE Profile

Menu: **PPPoE Profile**

1. Pilih router di filter (opsional)
2. Klik **Tambah Profile**
3. Isi:
   - **Router Tujuan**
   - **Nama Profile** — contoh: `10Mbps`
   - **Rate Limit** — contoh: `10M/10M`
   - **Local Address** — contoh: `10.10.10.1`
   - **Remote Address (Pool)** — pilih pool yang sudah dibuat
   - **Harga (Rp)** — contoh: `150000`
   - **Masa Aktif (hari)** — contoh: `30`
4. Klik **Buat di MikroTik**

Profile ini menentukan **kecepatan**, **pool IP**, **harga billing**, dan **durasi langganan** per user.

---

### 5. Tambah PPPoE User

Menu: **PPPoE User**

1. Pilih router di filter (opsional)
2. Klik **Tambah User**
3. Isi:
   - **Router Tujuan**
   - **Profile** — pilih profile yang sesuai
   - **Username & Password**
   - **Override Masa Aktif** (opsional) — kosongkan untuk pakai default dari profile
4. Klik **Simpan**

User/secret langsung dibuat di MikroTik dengan masa aktif terhitung dari hari ini.

**Aksi per user:**

| Aksi | Keterangan |
|------|------------|
| **Edit** | Ubah password, profile, atau reset masa aktif |
| **Perpanjang** | Tambah hari masa aktif + otomatis **enable** jika disabled |
| **Enable/Disable** | Aktifkan/nonaktifkan user di MikroTik |
| **Hapus** | Hapus user dari MikroTik dan database |

**Bulk action** — centang beberapa user lalu: Aktifkan, Nonaktifkan, Perpanjang, atau Hapus sekaligus.

---

### 6. Accounting (Laporan Pendapatan)

Menu: **Accounting**

1. Pilih **Periode** (bulan/tahun)
2. Pilih **Router** (opsional)
3. Klik **Muat**

Menampilkan:

- **Total pendapatan**, jumlah transaksi, rata-rata per transaksi
- **Chart harian** — pendapatan per hari dalam bulan
- **Chart per profile** — breakdown pendapatan per paket
- **Tabel detail** — setiap transaksi user baru atau perpanjangan

Pendapatan dihitung otomatis dari **harga profile** saat:

- User **baru** dibuat → tipe **Baru**
- User **diperpanjang** (single/bulk/edit) → tipe **Perpanjang**

---

### 7. Monitoring

Menu: **Monitoring**

Menampilkan daftar **koneksi PPPoE aktif** dari router yang sedang aktif — username, IP, uptime, bytes RX/TX.

---

## Cron Job — Auto Disable PPPoE

MiPI menjalankan cron job **setiap 1 menit** untuk mengecek masa aktif semua PPPoE User.

```
services/cron.js → schedule: * * * * * (setiap menit)
```

**Alur cron:**

1. Cari user dengan `active_until` sudah lewat dan status masih **aktif** (`is_disabled = 0`)
2. **Disable** secret di MikroTik via API
3. **Putuskan** sesi PPPoE aktif user tersebut
4. Update status di database → `is_disabled = 1`
5. Catat log aktivitas `AUTO_DISABLE`

**Enable** user tidak dilakukan otomatis oleh cron — dilakukan saat admin:

- Klik **Enable** manual, atau
- **Perpanjang** masa aktif (otomatis enable + update `active_until`)

```
Masa aktif habis  →  Cron DISABLE + disconnect
Admin perpanjang  →  ENABLE + active_until diperbarui
```

Log cron muncul di console/PM2:

```
[CRON] 2 secret dinonaktifkan karena masa aktif habis
```

---

## Accounting Pendapatan

| Sumber | Periode | Nominal |
|--------|---------|---------|
| User baru (`created_at`) | Bulan pendaftaran | Harga profile |
| Perpanjang (`updated_at`) | Bulan perpanjangan | Harga profile |

Data historis user yang sudah ada sebelum fitur accounting ditambahkan tetap terhitung berdasarkan tanggal `created_at` / `updated_at` di database.

---

## Variabel Environment

| Variabel | Default | Keterangan |
|----------|---------|------------|
| `PORT` | `3201` | Port HTTP aplikasi |
| `HOST` | `0.0.0.0` | Bind address |
| `SESSION_SECRET` | *(built-in)* | Secret session cookie — **wajib diganti production** |
| `NODE_BIN` | `/usr/bin/node` | Path binary Node (untuk PM2/start.sh) |

Contoh file environment: salin `.env.example` ke `.env` lalu sesuaikan.

```bash
cp .env.example .env
```

Contoh menjalankan dengan env:

```bash
PORT=3201 SESSION_SECRET=rahasia-kuat-min-32-karakter npm start
```

---

## Struktur Proyek

```
api_pppoe_mikrotik/
├── app.js                  # Entry point Express
├── start.sh                # Launcher + auto-rebuild better-sqlite3
├── ecosystem.config.js     # Konfigurasi PM2
├── database/
│   └── db.js               # Schema SQLite, migrasi, session store
├── services/
│   ├── mikrotik.js         # Wrapper API RouterOS
│   ├── cron.js             # Cron auto-disable expired user
│   ├── accounting.js       # Logika laporan pendapatan
│   └── ippool-stats.js     # Statistik penggunaan IP pool
├── routes/
│   ├── auth.js             # Login/logout
│   ├── dashboard.js        # Dashboard
│   ├── router.js           # Manajemen router + traffic + pppoe-active
│   ├── ippool.js           # IP Pool
│   ├── profiles.js         # PPPoE Profile
│   ├── secrets.js          # PPPoE User
│   ├── accounting.js       # Accounting
│   └── monitoring.js       # Monitoring koneksi aktif
├── views/                  # Template EJS (AdminLTE)
├── public/                 # Asset statis
└── data/
    └── billing.db          # Database (auto-created, gitignored)
```

---

## Troubleshooting

### Gagal koneksi ke MikroTik

- Pastikan API service aktif dan port benar (8728/8729)
- Cek firewall router & server
- Test koneksi dari menu **Router → Test Koneksi**
- Pastikan username/password API benar

### `better-sqlite3` error NODE_MODULE_VERSION

```bash
npm run rebuild
# atau
./start.sh   # otomatis rebuild jika versi Node berbeda
```

### Halaman 404 setelah update

Restart aplikasi:

```bash
pm2 restart api_pppoe_mikrotik
```

### User tidak otomatis disable saat expired

- Pastikan aplikasi **terus berjalan** (PM2/systemd)
- Cron hanya jalan saat proses Node aktif
- Cek `active_until` user sudah terisi di database

### Kolom Used IP Pool error / invalid credentials

Pastikan password router tersimpan benar di menu **Router → Edit**.

---

## Lisensi

MIT — lihat [LICENSE](LICENSE).

---

## Screenshot

<img width="1366" height="643" alt="MiPI" src="https://github.com/user-attachments/assets/0ee7a382-8372-4ce7-9715-7bedb3eb2ead" />

<img width="1366" height="647" alt="MiPI2" src="https://github.com/user-attachments/assets/0fd04172-e5af-4e69-b2af-04487fa289a7" />

<img width="1366" height="643" alt="MiPI3" src="https://github.com/user-attachments/assets/f47e6893-3352-4e26-944e-f447cbcbca24" />


## Author

**Saputra Budi**  
GitHub: [https://github.com/saputrabudi](https://github.com/saputrabudi)

## DONASI

<img width="1137" height="1600" alt="DANA QRIS" src="https://github.com/user-attachments/assets/25ee8052-9620-4036-8672-e338dd576462" />

