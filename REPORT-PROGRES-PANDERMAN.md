# Laporan Progres Panderman

**Tanggal pemeriksaan:** 22 November 2026
**Lokasi proyek lokal:** `/home/oman/Projects/Panderman`
**Fokus:** backend dan kesiapan menjalankan aplikasi

## Ringkasan

Implementasi backend Panderman sudah berkembang cukup jauh di salinan proyek lokal. Perubahan mencakup autentikasi, katalog dan inventori, checkout, pesanan, pembayaran, administrasi, laporan, dan beberapa perbaikan validasi. Aplikasi telah berhasil menjalani pemeriksaan build produksi dan pemeriksaan tipe. PostgreSQL lokal merespons dan status migrasinya up to date saat terakhir diperiksa.

Semua perubahan kode yang dirangkum di sini masih berada di komputer lokal. Belum ada commit atau push ke GitHub, dan belum ada perubahan status atau komentar Jira. Ini sesuai rencana untuk merapikan dan meninjau pekerjaan sebelum sinkronisasi di tahap akhir.

## Pekerjaan yang sudah ada di kode lokal

### Akun dan akses

- Alur daftar, masuk, keluar, dan reset kata sandi dengan email.
- 2FA diwajibkan untuk admin; proteksi halaman admin memeriksa sesi dan peran.
- Tautan reset kata sandi di email ditangani dengan escaping HTML.

### Katalog dan inventori

- Membaca dan mengelola barang, paket, isi paket, zona pengiriman, serta pengaturan toko melalui PostgreSQL/Prisma.
- Seed mengisi 16 barang, 3 paket, dan zona pengiriman; hasil seed yang dilaporkan sebelumnya juga mencatat 14 relasi isi paket.
- Gambar barang menggunakan penyimpanan Blob.
- Komposisi paket aktif dilindungi dari perubahan yang dapat mengubah perhitungan stok pesanan yang sedang berjalan.

### Checkout dan pesanan

- Checkout menyimpan pesanan ke database dan memvalidasi masukan di sisi server.
- Harga dihitung ulang di server; salinan harga disimpan untuk menjaga riwayat nilai pesanan.
- Transaksi database dan penguncian baris digunakan untuk mencegah bentrok stok dan tanggal pemasangan.
- Customer dapat melihat pesanan, membatalkan pesanan, dan menerima atau menolak usulan jadwal.
- Tanggal pemasangan yang sudah lewat ditolak; perhitungan tanggal memakai zona waktu Asia/Jakarta.
- Batas waktu pembayaran dan proses kedaluwarsa pesanan otomatis tersedia melalui endpoint cron.

### Pembayaran dan proses admin

- Upload bukti pembayaran, verifikasi atau penolakan oleh admin, dan pencatatan pembayaran tunai.
- Upload bukti pembayaran dan dokumen identitas diarahkan ke private storage; akses file privat dibatasi untuk admin.
- Alur admin untuk menyetujui jadwal, mengusulkan jadwal pengganti, dan mencatat pengembalian atau kerusakan barang serta denda.
- Alur deposit belum dapat dinyatakan selesai karena aturan bisnisnya masih menunggu keputusan kelompok (sesuai arahan Anda).

### Nota dan laporan

- Nota pesanan mengambil data dari database dan tersedia sebagai PDF.
- Halaman/API laporan menyediakan jumlah pesanan dan pendapatan per periode, termasuk ekspor CSV.
- Pengaturan toko disimpan ke database.

### Perbaikan dan konfigurasi

- Validasi format file menggunakan pemeriksaan signature untuk JPG, PNG, dan PDF.
- Label pembayaran pada ringkasan pesanan diperbaiki agar mengikuti metode pembayaran.
- Konfigurasi Next.js dan ukuran body Server Actions disesuaikan dengan kebutuhan upload.
- Beberapa migrasi Prisma ditambahkan untuk 2FA admin, dokumen identitas privat, tenggat pembayaran, dan snapshot harga pesanan.

## Pemeriksaan teknis

| Pemeriksaan | Hasil terakhir |
|---|---|
| PostgreSQL lokal | Menerima koneksi pada `127.0.0.1:5432` saat diperiksa di luar sandbox |
| Prisma migration status | 8 migrasi ditemukan; database up to date |
| `npx prisma validate` | Berhasil |
| `npx tsc --noEmit` | Berhasil |
| Build produksi Next.js | Berhasil saat dijalankan di luar sandbox; kompilasi, TypeScript, pengumpulan data, dan pembuatan halaman selesai |
| `git diff --check` | Bersih pada pemeriksaan terakhir |

Build di dalam sandbox sebelumnya gagal karena batasan proses anak Node pada sandbox, bukan karena error kompilasi aplikasi. Build berhasil setelah dijalankan di luar sandbox. Suite test tidak dijalankan ulang dalam pemeriksaan laporan ini.

## Status Jira dan GitHub

- Pencarian Jira saat ini menunjukkan **64 work item belum berstatus Done**, termasuk epic. Banyak tiket teknis yang tampak telah memiliki implementasi lokal masih berstatus To Do di Jira.
- Contoh tiket yang sesuai dengan pekerjaan lokal: SCRUM-31–35 (autentikasi), SCRUM-44 dan SCRUM-73–74 (inventori), SCRUM-51–54 dan SCRUM-59–65 (checkout/pesanan), SCRUM-75–81 (administrasi), SCRUM-82 (laporan), serta SCRUM-84 (email).
- Status Jira sengaja belum diubah. Implementasi perlu dicocokkan dengan acceptance criteria dan diuji dari web sebelum tiket dipindah.
- GitHub belum menerima commit atau push dari perubahan ini.
- Figma hanya bisa dilihat dari akses yang tersedia; akun saat ini tidak memiliki izin edit pada file. Wireframe yang diminta SCRUM-22 perlu ditinjau kembali setelah akses tersedia.

## Hal yang masih perlu diselesaikan

1. **Aturan deposit:** tanyakan ke anggota kelompok apakah perlu deposit dan berapa aturan pembayaran/pengembaliannya. SCRUM-61 dan SCRUM-80 bergantung pada keputusan ini.
2. **Email produksi:** `EMAIL_FROM` saat ini masih memakai domain `resend.dev`. Untuk pengiriman kepada pengguna dengan domain sendiri, domain pengirim perlu diverifikasi di Resend dan DNS disetel.
3. **Deployment dan layanan cloud:** siapkan PostgreSQL terkelola, konfigurasi Vercel, dan rahasia deployment saat tim siap melakukan deployment. SCRUM-90/91 masih terkait tahap ini.
4. **Konfigurasi storage/cron:** variabel untuk Vercel Blob dan `CRON_SECRET` belum tersedia di `.env` lokal; diperlukan bila menguji integrasi tersebut dengan layanan cloud.
5. **Rahasia autentikasi produksi:** rahasia Better Auth yang sekarang disetel terdeteksi terlalu lemah untuk produksi. Buat nilai acak yang kuat sebelum deployment; jangan masukkan secret ke Git.
6. **Figma SCRUM-22:** file perlu izin edit untuk melengkapi wireframe yang belum tersedia.
7. **Audit manual web:** lanjutkan uji alur customer dan admin, catat bug UI/UX, lalu rapikan sebelum pembaruan GitHub dan Jira.

## Kondisi repository saat laporan dibuat

Ada 35 file terlacak yang berubah serta file baru untuk migrasi, endpoint admin/cron/nota, reset password, laporan, dan storage. `git diff --check` bersih. Perubahan belum di-commit atau di-push. File `.env` dan nilai rahasia tidak dicantumkan dalam laporan.

## Langkah berikutnya

1. Lanjutkan pengujian alur backend yang dapat diuji dengan PostgreSQL lokal.
2. Catat hasil dan bug dari pengujian di browser.
3. Minta keputusan kelompok untuk aturan deposit dan akses edit Figma bila wireframe akan dikerjakan.
4. Setelah implementasi dan audit siap, tinjau diff, commit/push ke GitHub, lalu perbarui status Jira sesuai pekerjaan yang benar-benar selesai.
