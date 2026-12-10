"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { SpinnerGapIcon as Loader2, EnvelopeSimpleIcon as Mail } from "@phosphor-icons/react/ssr";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { getPostLoginPath } from "@/app/actions";
import { authClient } from "@/lib/auth-client";

function Field({ id, label, ...props }: { id: string; label: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} name={id} className="h-11" {...props} />
    </div>
  );
}

export function LoginForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [verify, setVerify] = useState<{ email: string; password: string; next?: string } | null>(null);

  if (verify) return <VerifyEmailStep {...verify} />;

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();

        const formData = new FormData(e.currentTarget);
        const email = formData.get("identitas") as string;
        const password = formData.get("password") as string;
        const requestedNext = new URLSearchParams(window.location.search).get("next");
        const safeNext = requestedNext?.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : undefined;

        start(async () => {
          const error = await signInAndGo(router, email, password, safeNext);
          if (error?.code === "EMAIL_NOT_VERIFIED") {
            // Server sudah mengirim OTP (emailVerification.sendOnSignIn).
            setVerify({ email, password, next: safeNext });
          } else if (error) {
            toast.error(error.message || "Login gagal.");
          }
        });
      }}
    >
      <div className="space-y-1">
        <h1 className="font-display text-4xl leading-[1.05]">
          Masuk
        </h1>
        <p className="text-sm text-muted-foreground">
          Gunakan email dan password yang terdaftar.
        </p>
      </div>

      <Field
        id="identitas"
        label="Email"
        type="email"
        placeholder="nama@email.com"
        autoComplete="username"
        required
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          <Link
            href="/lupa-password"
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Lupa password?
          </Link>
        </div>

        <Input
          id="password"
          name="password"
          type="password"
          className="h-11"
          autoComplete="current-password"
          required
          minLength={8}
        />
      </div>

      <Button
        type="submit"
        disabled={pending}
        className="w-full"
      >
        {pending && <Loader2 className="animate-spin" />}
        Masuk
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        Belum punya akun?{" "}
        <Link
          href="/daftar"
          className="font-medium text-foreground hover:underline"
        >
          Daftar
        </Link>
      </p>
    </form>
  );
}

export function RegisterForm() {
  const [pending, start] = useTransition();
  const [verify, setVerify] = useState<{ email: string; password: string } | null>(null);

  if (verify) return <VerifyEmailStep {...verify} />;

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();

        const formData = new FormData(e.currentTarget);

        const name = formData.get("nama") as string;
        const email = formData.get("identitas") as string;
        const password = formData.get("password") as string;

        start(async () => {
          const { error } = await authClient.signUp.email({
            name,
            email,
            password,
            callbackURL: "/masuk",
          });

          if (error) {
            console.error("REGISTRATION ERROR:", error);
            toast.error(error.message || "Registrasi gagal.");
            return;
          }

          setVerify({ email, password });
        });
      }}
    >
      <div className="space-y-1">
        <h1 className="font-display text-4xl leading-[1.05]">
          Buat akun
        </h1>

        <p className="text-sm text-muted-foreground">
          Gratis. Katalog bisa dilihat tanpa akun, akun dibutuhkan saat checkout.
        </p>
      </div>

      <Field
        id="nama"
        label="Nama lengkap"
        autoComplete="name"
        required
      />

      <Field
        id="identitas"
        label="Email"
        type="email"
        placeholder="nama@email.com"
        autoComplete="email"
        required
      />

      <Field
        id="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        required
        placeholder="Minimal 8 karakter"
      />

      <Button
        type="submit"
        disabled={pending}
        className="w-full"
      >
        {pending && <Loader2 className="animate-spin" />}
        Daftar
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        Sudah punya akun?{" "}
        <Link
          href="/masuk"
          className="font-medium text-foreground hover:underline"
        >
          Masuk
        </Link>
      </p>
    </form>
  );
}

const RESEND = 60;

export function OtpForm({ to }: { to: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [left, setLeft] = useState(RESEND);
  const [pending, start] = useTransition();
  const [sendingOtp, setSendingOtp] = useState(false);
  const [otpSent, setOtpSent] = useState(false);

  useEffect(() => {
    if (left <= 0) return;

    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  // Mengirim OTP ketika halaman verifikasi dibuka.
  useEffect(() => {
    let active = true;

    async function sendInitialOtp() {
      setSendingOtp(true);

      const { error } = await authClient.twoFactor.sendOtp();

      if (!active) return;

      if (error) {
        toast.error(error.message || "Gagal mengirim kode OTP.");
      } else {
        setOtpSent(true);
        toast.success("Kode OTP berhasil dikirim ke email.");
      }

      setSendingOtp(false);
    }

    void sendInitialOtp();

    return () => {
      active = false;
    };
  }, []);

  // Memverifikasi OTP.
  function verify(v: string) {
    if (v.length !== 6 || pending || !otpSent) return;

    start(async () => {
      const { error } = await authClient.twoFactor.verifyOtp({
        code: v,
        trustDevice: false,
      });

      if (error) {
        setCode("");
        toast.error(error.message || "Kode OTP tidak valid.");
        return;
      }

      toast.success("Berhasil masuk!");
      router.replace(await getPostLoginPath());
      router.refresh();
    });
  }

  // Mengirim ulang OTP.
  async function resendOtp() {
    setSendingOtp(true);

    const { error } = await authClient.twoFactor.sendOtp();

    if (error) {
      toast.error(error.message || "Gagal mengirim ulang OTP.");
    } else {
      setCode("");
      setLeft(RESEND);
      setOtpSent(true);
      toast.success("Kode OTP baru berhasil dikirim.");
    }

    setSendingOtp(false);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <span className="grid size-11 place-items-center rounded-full bg-janur text-janur-foreground">
          <Mail className="size-5" />
        </span>

        <h1 className="font-display text-4xl leading-[1.05]">
          Masukkan kode verifikasi
        </h1>

        <p className="text-sm text-muted-foreground">
          Kode 6 digit dikirim ke email{" "}
          <b className="text-foreground">{to || "akun Anda"}</b>.
          Berlaku 5 menit.
        </p>
      </div>

      <InputOTP
        maxLength={6}
        value={code}
        disabled={pending || !otpSent || sendingOtp}
        onChange={(v) => {
          setCode(v);
          if (v.length === 6) verify(v);
        }}
        autoFocus
      >
        <InputOTPGroup className="w-full justify-between">
          {Array.from({ length: 6 }, (_, i) => (
            <InputOTPSlot
              key={i}
              index={i}
              className="size-12 text-lg"
            />
          ))}
        </InputOTPGroup>
      </InputOTP>

      {!otpSent ? (
        <p className="text-sm text-muted-foreground">
          {sendingOtp
            ? "Sedang mengirim kode OTP..."
            : "Kode OTP belum berhasil dikirim. Silakan coba kirim ulang."}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Masukkan kode OTP yang dikirim ke email kamu.
        </p>
      )}

      <Button
        className="w-full"
        disabled={code.length < 6 || pending || !otpSent}
        onClick={() => verify(code)}
      >
        {pending && <Loader2 className="animate-spin" />}
        Verifikasi
      </Button>

      <div className="flex justify-between text-sm">
        <Link
          href="/masuk"
          className="text-muted-foreground hover:text-foreground"
        >
          ← Kembali
        </Link>

        {left > 0 ? (
          <span className="text-muted-foreground tabular">
            Kirim ulang dalam {left} dtk
          </span>
        ) : (
          <button
            type="button"
            className="font-medium text-primary"
            disabled={sendingOtp}
            onClick={resendOtp}
          >
            {sendingOtp ? "Mengirim..." : "Kirim ulang kode"}
          </button>
        )}
      </div>
    </div>
  );
}

export function ForgotForm() {
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  if (sent)
    return (
      <div className="space-y-3">
        <h1 className="font-display text-4xl leading-[1.05]">Cek pesan Anda</h1>
        <p className="text-sm text-muted-foreground">Jika akun terdaftar, tautan atur ulang password sudah dikirim.</p>
        <Link href="/masuk" className="text-sm font-medium text-primary">← Kembali ke masuk</Link>
      </div>
    );
  return (
    <form className="space-y-5" onSubmit={(e) => {
      e.preventDefault();
      const email = new FormData(e.currentTarget).get("identitas") as string;
      start(async () => {
        const { error } = await authClient.requestPasswordReset({
          email,
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) {
          toast.error(error.message || "Gagal mengirim tautan reset password.");
          return;
        }
        setSent(true);
      });
    }}>
      <div className="space-y-1">
        <h1 className="font-display text-4xl leading-[1.05]">Lupa password</h1>
        <p className="text-sm text-muted-foreground">Kami kirim tautan atur ulang password ke email yang terdaftar.</p>
      </div>
      <Field id="identitas" label="Email" type="email" autoComplete="email" required />
      <Button type="submit" disabled={pending} className="w-full">{pending && <Loader2 className="animate-spin" />}Kirim tautan</Button>
      <Link href="/masuk" className="block text-center text-sm text-muted-foreground hover:text-foreground">← Kembali</Link>
    </form>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const invalidLink = searchParams.has("error") || !token;
  const [pending, start] = useTransition();

  if (invalidLink) {
    return (
      <div className="space-y-3">
        <h1 className="font-display text-4xl leading-[1.05]">Tautan tidak valid</h1>
        <p className="text-sm text-muted-foreground">Tautan reset password sudah kedaluwarsa atau tidak valid. Minta tautan baru.</p>
        <Link href="/lupa-password" className="text-sm font-medium text-primary">Minta tautan baru</Link>
      </div>
    );
  }

  return (
    <form className="space-y-5" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const password = form.get("password") as string;
      const confirm = form.get("konfirmasi") as string;
      if (password !== confirm) {
        toast.error("Konfirmasi password tidak sama.");
        return;
      }

      start(async () => {
        const { error } = await authClient.resetPassword({ newPassword: password, token: token! });
        if (error) {
          toast.error(error.message || "Gagal mengatur ulang password.");
          return;
        }
        toast.success("Password berhasil diperbarui.");
        router.replace("/masuk");
      });
    }}>
      <div className="space-y-1">
        <h1 className="font-display text-4xl leading-[1.05]">Buat password baru</h1>
        <p className="text-sm text-muted-foreground">Gunakan minimal 8 karakter.</p>
      </div>
      <Field id="password" label="Password baru" name="password" type="password" minLength={8} autoComplete="new-password" required />
      <Field id="konfirmasi" label="Ulangi password baru" name="konfirmasi" type="password" minLength={8} autoComplete="new-password" required />
      <Button type="submit" disabled={pending} className="w-full">{pending && <Loader2 className="animate-spin" />}Simpan password baru</Button>
    </form>
  );
}

/** Kirim user ke halaman setelah login; admin diarahkan ke /verifikasi oleh twoFactorClient. */
async function signInAndGo(router: ReturnType<typeof useRouter>, email: string, password: string, next?: string) {
  const { data, error } = await authClient.signIn.email({ email, password, callbackURL: next ?? "/pesanan" });
  if (error) return error;
  if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) return null;
  router.replace(next ?? await getPostLoginPath());
  router.refresh();
  return null;
}

/** FR-03: OTP verifikasi email, sekali setelah daftar (atau saat akun lama belum terverifikasi). */
function VerifyEmailStep({ email, password, next }: { email: string; password: string; next?: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [left, setLeft] = useState(RESEND);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  function verify(otp: string) {
    if (otp.length !== 6 || pending) return;
    start(async () => {
      const { error } = await authClient.emailOtp.verifyEmail({ email, otp });
      if (error) {
        setCode("");
        toast.error(
          error.code === "OTP_EXPIRED" ? "Kode sudah kedaluwarsa. Kirim ulang kode."
          : error.code === "TOO_MANY_ATTEMPTS" ? "Terlalu banyak percobaan. Kirim ulang kode."
          : "Kode OTP salah.",
        );
        return;
      }
      toast.success("Email terverifikasi.");
      const signInError = await signInAndGo(router, email, password, next);
      if (signInError) router.replace("/masuk");
    });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <span className="grid size-11 place-items-center rounded-full bg-janur text-janur-foreground">
          <Mail className="size-5" />
        </span>
        <h1 className="font-display text-4xl leading-[1.05]">Verifikasi email</h1>
        <p className="text-sm text-muted-foreground">
          Kode 6 digit dikirim ke <b className="text-foreground">{email}</b>. Berlaku 5 menit.
        </p>
      </div>
      <InputOTP maxLength={6} value={code} disabled={pending} onChange={(v) => { setCode(v); if (v.length === 6) verify(v); }} autoFocus>
        <InputOTPGroup className="w-full justify-between">
          {Array.from({ length: 6 }, (_, i) => <InputOTPSlot key={i} index={i} className="size-12 text-lg" />)}
        </InputOTPGroup>
      </InputOTP>
      <Button className="w-full" disabled={code.length < 6 || pending} onClick={() => verify(code)}>
        {pending && <Loader2 className="animate-spin" />}
        Verifikasi
      </Button>
      <div className="flex justify-end text-sm">
        {left > 0 ? (
          <span className="text-muted-foreground tabular">Kirim ulang dalam {left} dtk</span>
        ) : (
          <button
            type="button"
            className="font-medium text-primary"
            onClick={async () => {
              const { error } = await authClient.emailOtp.sendVerificationOtp({ email, type: "email-verification" });
              if (error) return toast.error(error.message || "Gagal mengirim ulang kode.");
              setCode("");
              setLeft(RESEND);
              toast.success("Kode baru dikirim.");
            }}
          >
            Kirim ulang kode
          </button>
        )}
      </div>
    </div>
  );
}
