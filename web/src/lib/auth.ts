
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { emailOTP, twoFactor } from "better-auth/plugins";
import { generateRandomString, symmetricEncrypt } from "better-auth/crypto";

import { prisma } from "@/lib/prisma";
import { sendOTPEmail, sendPasswordResetEmail } from "@/lib/email";

export const auth = betterAuth({
  appName: "Panderman",

  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,

  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),

  // 2FA diwajibkan untuk admin. Pelanggan dapat masuk dengan password saja.
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          return {
            data: {
              ...user,
              twoFactorEnabled: user.role === "admin",
            },
          };
        },
      },
    },
  },

  // NFR-04: timeout 30 menit tanpa aktivitas. Tiap dipakai (maks. sekali per 5 menit) masa berlakunya diperpanjang.
  session: {
    expiresIn: 60 * 30,
    updateAge: 60 * 5,
  },

  emailAndPassword: {
    enabled: true,
    // FR-03 (keputusan tim): email diverifikasi dengan OTP sekali saat daftar.
    // Akun lama yang belum terverifikasi diminta OTP saat login berikutnya.
    requireEmailVerification: true,
    async sendResetPassword({ user, url }) {
      await sendPasswordResetEmail(user.email, url);
    },
  },

  emailVerification: {
    sendOnSignIn: true,
  },

  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "user",
        input: false,
      },
      phone: {
        type: "string",
        required: false,
      },
    },
  },

  plugins: [
    emailOTP({
      overrideDefaultEmailVerification: true,
      expiresIn: 5 * 60,
      allowedAttempts: 5,
      async sendVerificationOTP({ email, otp }) {
        await sendOTPEmail(email, otp);
      },
    }),
    twoFactor({
      issuer: "Panderman",
      accountLockout: {
        enabled: true,
        maxFailedAttempts: 5,
        durationSeconds: 15 * 60,
      },

      otpOptions: {
        period: 5,
        allowedAttempts: 5,

        async sendOTP({ user, otp }, ctx) {
          console.log("Fungsi pengiriman OTP dipanggil.");
          // Better Auth stores account lockout counters on the TwoFactor row.
          // OTP-only admins are enabled by role and may not have that row yet.
          if ((user as typeof user & { role?: string }).role === "admin" && ctx) {
            const secretConfig = ctx.context.secretConfig;
            const secret = await symmetricEncrypt({ key: secretConfig, data: generateRandomString(32) });
            const backupCodes = await symmetricEncrypt({ key: secretConfig, data: "[]" });
            await prisma.twoFactor.upsert({
              where: { userId: user.id },
              update: {},
              create: { userId: user.id, secret, backupCodes, verified: false },
            });
          }
          await sendOTPEmail(user.email, otp);
        },
      },
    }),
  ],
});
