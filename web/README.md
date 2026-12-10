# Web Panderman

Aplikasi Next.js App Router untuk layanan sewa tenda dan perlengkapan acara. Backend menggunakan PostgreSQL melalui Prisma; autentikasi menggunakan Better Auth.

## Perintah

Jalankan dari direktori `web`:

```bash
npm install
npx prisma migrate dev
npx prisma generate
npx tsx prisma/seed.ts   # data awal; hati-hati pada DB yang sudah berisi data
npm run dev
```

Buka http://localhost:3000. Untuk tes logika lokal: `npm test`.

## Konfigurasi

Buat `.env` lokal. Isi `DATABASE_URL`, `BETTER_AUTH_SECRET` (acak dan minimal 32 karakter), `BETTER_AUTH_URL=http://localhost:3000`, `RESEND_API_KEY`, dan `EMAIL_FROM`. Email OTP/reset memerlukan konfigurasi Resend yang valid. Jangan commit `.env` atau secret.

- **Tanpa Resend (development):** kalau `RESEND_API_KEY` kosong, kode OTP, link reset, dan nota dicetak di terminal `npm run dev` (baris `[email dev]`).
- **Akun admin:** isi `ADMIN_EMAIL` dan `ADMIN_PASSWORD` (minimal 8 karakter, opsional `ADMIN_NAME`) lalu jalankan seed. Admin wajib OTP saat login.
- **Sesi login:** berakhir setelah 30 menit tanpa aktivitas (NFR-04).
- **Cron:** isi `CRON_SECRET`. `/api/cron/expire-unpaid-orders` (tiap jam) membatalkan pesanan yang lewat batas bayar, `/api/cron/payment-reminders` (harian) mengirim pengingat pelunasan H-3. Keduanya terjadwal di `vercel.json`.

## Struktur penting

- `src/app/actions.ts`: aksi backend dan validasi server.
- `src/lib/data/`: query dan transformasi data Prisma.
- `src/lib/auth.ts`: konfigurasi Better Auth.
- `prisma/schema.prisma`, `prisma/migrations/`: skema dan migrasi database.
- `prisma/seed.ts`: data awal katalog/paket/zona.

Upload lokal tersimpan sesuai kebijakan aplikasi; file identitas dan bukti pembayaran bersifat privat. Sebelum push, periksa `git status` dan pastikan file rahasia atau data pengguna tidak ikut.
