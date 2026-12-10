import { Resend } from "resend";

function getResend() {
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY belum diisi di .env");
  return new Resend(process.env.RESEND_API_KEY);
}

// Development tanpa RESEND_API_KEY: tampilkan isi email di terminal server supaya login admin & reset bisa dites lokal.
function printInDev(label: string, value: string) {
  if (process.env.RESEND_API_KEY || process.env.NODE_ENV === "production") return false;
  console.log(`[email dev] ${label}: ${value}`);
  return true;
}

function getSender() {
  if (!process.env.EMAIL_FROM) throw new Error("EMAIL_FROM belum diisi di .env");
  return process.env.EMAIL_FROM;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export async function sendOrderNotification(email: string | null | undefined, code: string, subject: string, message: string) {
  if (!email) return;
  if (printInDev(`${subject} (${code}) untuk ${email}`, message)) return;
  try {
    const { error } = await getResend().emails.send({
      from: getSender(),
      to: email,
      subject,
      html: `<div><h2>${escapeHtml(subject)}</h2><p>Nomor pesanan <strong>${escapeHtml(code)}</strong></p><p>${escapeHtml(message)}</p><p>Silakan buka akun Panderman untuk melihat rincian terbaru.</p></div>`,
    });
    if (error) throw error;
  } catch (error) {
    console.error("Gagal mengirim pemberitahuan pesanan:", error instanceof Error ? error.message : "kesalahan email");
  }
}

/** FR-30: kirim nota PDF ke email penyewa. Gagal kirim tidak membatalkan pembayaran. */
export async function sendNotaEmail(email: string | null | undefined, code: string, lunas: boolean, pdf: Uint8Array) {
  if (!email) return;
  if (printInDev(`Nota ${lunas ? "lunas" : "DP"} ${code} untuk ${email}`, `${pdf.byteLength} byte PDF`)) return;
  try {
    const { error } = await getResend().emails.send({
      from: getSender(),
      to: email,
      subject: `Nota ${lunas ? "lunas" : "DP"} pesanan ${code}`,
      html: `<div><h2>Nota ${lunas ? "lunas" : "DP"} Panderman</h2><p>Pembayaran untuk pesanan <strong>${escapeHtml(code)}</strong> sudah kami terima. Nota terlampir dalam format PDF.</p></div>`,
      attachments: [{ filename: `nota-${code}.pdf`, content: Buffer.from(pdf) }],
    });
    if (error) throw error;
  } catch (error) {
    console.error("Gagal mengirim nota:", error instanceof Error ? error.message : "kesalahan email");
  }
}

export async function sendOTPEmail(
  email: string,
  otp: string
) {
  if (printInDev(`OTP untuk ${email}`, otp)) return;
  const { data, error } = await getResend().emails.send({
    from: getSender(),
    to: email,
    subject: "Kode Verifikasi Panderman",
    html: `
      <div>
        <h2>Verifikasi Login Panderman</h2>
        <p>Gunakan kode OTP berikut untuk melanjutkan login:</p>
        <h1>${otp}</h1>
        <p>Jangan bagikan kode ini kepada siapa pun.</p>
      </div>
    `,
  });

  if (error) {
    console.error("Gagal mengirim OTP:", error);
    throw new Error("Email OTP gagal dikirim.");
  }

  return data;
}

export async function sendPasswordResetEmail(email: string, url: string) {
  if (printInDev(`Link reset untuk ${email}`, url)) return;
  const { data, error } = await getResend().emails.send({
    from: getSender(),
    to: email,
    subject: "Atur Ulang Password Panderman",
    html: `
      <div>
        <h2>Atur ulang password Panderman</h2>
        <p>Klik tautan di bawah untuk membuat password baru. Tautan ini hanya berlaku sementara.</p>
        <p><a href="${escapeHtml(url)}">Atur ulang password</a></p>
        <p>Jika kamu tidak meminta perubahan ini, abaikan email ini.</p>
      </div>
    `,
  });

  if (error) {
    console.error("Gagal mengirim email reset password:", error);
    throw new Error("Email reset password gagal dikirim.");
  }

  return data;
}
