# Dynamic QR Manager (100% GitHub Pages + Database JSON)

Aplikasi pengelola QR Code dinamis dan multi-akun yang berjalan sepenuhnya di **GitHub Pages** tanpa server backend maupun database terpisah. Seluruh data QR, akun pengguna, konfigurasi, dan log aktivitas disimpan sebagai kode JSON di folder `data/`.

## Fitur Utama

1. **Mode QR General & Dinamis (`qr-create.html`, `redirect.html`)**
   - Mode **General (Default)**: QR langsung berisi URL tujuan yang diinputkan sehingga dapat dipindai dari perangkat/HP mana saja tanpa bergantung pada server maupun sinkronisasi.
   - Mode **Dinamis**: QR mengarah ke `redirect.html?id=KODE&to=...`, membaca `data/qr-codes.json` terbaru dari GitHub (dengan fallback `&to=` bila belum tersinkronisasi) lalu mengalihkan ke URL tujuan.
   - Validasi protokol `http://` / `https://` serta status aktif/nonaktif QR.

2. **Sistem Akun & Penyaringan Pembuat Link (`login.html`, `users.html`)**
   - Setiap pengguna harus masuk dengan akun sebelum membuat atau mengelola QR.
   - Setiap QR mencatat identitas pembuat (`created_by`, `created_by_username`).
   - Dashboard menyediakan filter berdasarkan **Pembuat (Akun)** (`Semua pembuat`, `Milik saya`, atau per akun tertentu).
   - **Peran Admin & Member**:
     - `Admin`: melihat & mengelola seluruh QR, menyetujui/menonaktifkan akun, mengubah peran, serta mengatur kebijakan pendaftaran.
     - `Member`: membuat QR dan mengedit/menonaktifkan/menghapus QR miliknya sendiri.

3. **Database Berupa Kode di GitHub (`data/*.json`)**
   - `data/qr-codes.json` — daftar QR Code & riwayat perubahan URL.
   - `data/users.json` — akun pengguna (kata sandi di-hash PBKDF2-SHA256 + salt acak).
   - `data/activity.json` — log aktivitas sistem.
   - `data/config.json` — konfigurasi repository & aturan akun.

## Cara Menjalankan di GitHub Pages

1. Upload / push seluruh isi folder `dynamic-qr/` ke repository GitHub Anda (branch `main`).
2. Buka **Settings → Pages** di repository GitHub:
   - Pilih **Source: GitHub Actions** (workflow `.github/workflows/pages.yml` sudah tersedia) atau **Deploy from a branch (`main` / `/ (root)`)**.
3. Buka URL GitHub Pages Anda (`https://<username>.github.io/<nama-repo>/`).
4. Buat **GitHub Personal Access Token (Fine-grained PAT)** dengan izin **Contents: Read and write** hanya untuk repository tersebut:
   - Buka halaman **Masuk** (`login.html`) atau menu **Akun & GitHub** (`users.html`).
   - Buka bagian **Koneksi Repository GitHub**, isi `Owner`, `Nama Repo`, `Branch`, dan `PAT`, lalu klik **Simpan & Uji Koneksi**.
   - Token hanya disimpan di browser Anda (`localStorage`) dan tidak pernah ditulis ke repository.
5. Buat akun **Admin pertama** di layar Setup Awal, lalu mulai buat dan kelola QR Code Anda.
