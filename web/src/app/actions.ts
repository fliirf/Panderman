"use server";

import { randomInt } from "node:crypto";
import { headers } from "next/headers";
import { addDays, todayISO } from "@/lib/dates";
import { toDate } from "@/lib/dates";
import { rentalWindow } from "@/lib/booking";
import { getAvailability, getSettings } from "@/lib/data";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ISODate, Settings } from "@/lib/types";
import { z } from "zod";
import { calculateOrderPrice, calculatePenalty, calculatePrice } from "@/lib/pricing";
import { saveIdentityDocument as saveIdentityDocumentFile, saveItemImage, savePaymentProof } from "@/lib/storage";
import { randomUUID } from "node:crypto";
import { sendNotaEmail, sendOrderNotification } from "@/lib/email";
import { buildNotaPdf } from "@/lib/nota";

async function emailNota(orderId: string) {
  const nota = await buildNotaPdf(orderId);
  if (nota) await sendNotaEmail(nota.order.customer.email, nota.order.code, nota.lunas, nota.pdf);
}

// Server Actions: pintu backend untuk form/klik di client.

/** Sisa stok tiap barang selama rentang keluar gudang. */
export async function checkAvailability(from: ISODate, to: ISODate) {
  return getAvailability(from, to);
}

export type SubmitOrderInput = {
  lines: { kind: "item" | "package"; id: string; qty: number }[];
  eventStart: ISODate;
  eventEnd: ISODate;
  installDate?: ISODate;
  customerPhone: string;
  prasmanan?: { mode: "antar" | "ambil"; pickupDate?: ISODate; returnDate?: ISODate };
  address?: { text: string; note: string; zoneId: string };
  scheme: "dp" | "lunas";
  method: "transfer" | "tunai";
};

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal tidak valid.").refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, "Tanggal tidak valid.");

const submitOrderSchema = z.object({
  lines: z.array(z.object({
    kind: z.enum(["item", "package"]),
    id: z.string().trim().min(1, "Barang atau paket tidak valid.").max(100),
    qty: z.number().int("Jumlah harus bilangan bulat.").min(1, "Jumlah minimal 1.").max(10000, "Jumlah terlalu banyak."),
  })).min(1, "Keranjang kosong.").max(50, "Jumlah jenis barang terlalu banyak."),
  eventStart: isoDateSchema,
  eventEnd: isoDateSchema,
  installDate: isoDateSchema.optional(),
  customerPhone: z.string().trim().min(8, "Masukkan nomor WhatsApp yang bisa dihubungi.").max(20, "Nomor WhatsApp terlalu panjang.").regex(/^[+\d\s()-]+$/, "Format nomor WhatsApp tidak valid."),
  prasmanan: z.object({
    mode: z.enum(["antar", "ambil"]),
    pickupDate: isoDateSchema.optional(),
    returnDate: isoDateSchema.optional(),
  }).optional(),
  address: z.object({
    text: z.string().trim().min(10, "Isi alamat lokasi acara dengan lengkap.").max(500, "Alamat terlalu panjang."),
    note: z.string().trim().max(500, "Catatan alamat terlalu panjang."),
    zoneId: z.string().trim().min(1, "Pilih zona pengiriman.").max(100),
  }).optional(),
  scheme: z.enum(["dp", "lunas"]),
  method: z.enum(["transfer", "tunai"]),
}).strict().superRefine((value, ctx) => {
  if (value.eventEnd < value.eventStart) {
    ctx.addIssue({ code: "custom", path: ["eventEnd"], message: "Tanggal selesai acara tidak boleh sebelum tanggal mulai." });
  }
  if (value.installDate && value.installDate >= value.eventStart) {
    ctx.addIssue({ code: "custom", path: ["installDate"], message: "Tanggal pemasangan harus sebelum tanggal acara." });
  }
  if (value.prasmanan?.mode === "ambil") {
    if (!value.prasmanan.pickupDate || !value.prasmanan.returnDate) {
      ctx.addIssue({ code: "custom", path: ["prasmanan"], message: "Tanggal ambil dan kembali alat prasmanan wajib diisi." });
    } else {
      if (value.prasmanan.pickupDate > value.eventStart) {
        ctx.addIssue({ code: "custom", path: ["prasmanan", "pickupDate"], message: "Tanggal ambil paling lambat di hari acara." });
      }
      if (value.prasmanan.returnDate < value.eventEnd) {
        ctx.addIssue({ code: "custom", path: ["prasmanan", "returnDate"], message: "Tanggal kembali harus setelah acara selesai." });
      }
    }
  }

  const uniqueLines = new Set<string>();
  value.lines.forEach((line, index) => {
    const key = `${line.kind}:${line.id}`;
    if (uniqueLines.has(key)) {
      ctx.addIssue({ code: "custom", path: ["lines", index], message: "Barang yang sama tidak boleh dikirim lebih dari sekali." });
    }
    uniqueLines.add(key);
  });
});

class OrderSubmissionError extends Error {}
type PersistedOrderLine =
  | { kind: "item"; itemId: string; qty: number; price: number }
  | { kind: "package"; packageId: string; qty: number; price: number };

async function getAdminSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user.role === "admin" ? session : null;
}

export async function getPostLoginPath() {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user.role === "admin" ? "/admin" : "/pesanan";
}

function isInstallDateAllowed(eventStart: Date | ISODate, installDate: Date | ISODate, settings: Settings) {
  const eventDay = typeof eventStart === "string" ? eventStart : eventStart.toISOString().slice(0, 10);
  const installDay = typeof installDate === "string" ? installDate : installDate.toISOString().slice(0, 10);
  return installDay >= todayISO()
    && installDay >= addDays(eventDay, -settings.installWindow.maxDaysBefore)
    && installDay <= addDays(eventDay, -settings.installWindow.minDaysBefore);
}

// User
const cartSchema = z.object({
  lines: z.array(z.object({ kind: z.enum(["item", "package"]), id: z.string().min(1).max(100), qty: z.number().int().min(1).max(10000) })).max(50),
  eventStart: isoDateSchema.optional(),
  eventEnd: isoDateSchema.optional(),
});
export type SavedCart = z.infer<typeof cartSchema>;

/** FR-12: keranjang milik akun yang sedang login (null bila belum login / belum ada). */
export async function loadCart(): Promise<SavedCart | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { cart: true } });
  const parsed = cartSchema.safeParse(user?.cart);
  return parsed.success ? parsed.data : null;
}

export async function saveCart(cart: SavedCart) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const };
  const parsed = cartSchema.safeParse(cart);
  if (!parsed.success) return { ok: false as const };
  await prisma.user.update({ where: { id: session.user.id }, data: { cart: parsed.data } });
  return { ok: true as const };
}

export async function uploadPaymentProof(orderId: string, form: FormData) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const, error: "Silakan masuk untuk mengunggah bukti pembayaran." };
  if (!orderIdSchema.safeParse(orderId).success) return { ok: false as const, error: "Pesanan tidak valid." };
  const file = form.get("bukti");
  if (!(file instanceof File)) return { ok: false as const, error: "Pilih file bukti pembayaran terlebih dahulu." };
  if (!["image/jpeg", "image/png", "application/pdf"].includes(file.type)) return { ok: false as const, error: "Bukti pembayaran harus JPG, PNG, atau PDF." };
  if (!file.size || file.size > 2 * 1024 * 1024) return { ok: false as const, error: "Ukuran bukti pembayaran maksimal 2 MB." };

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findFirst({
        where: { id: orderId, userId: session.user.id },
        include: { lines: true, payments: true, returnRecord: true, deliveryZone: true },
      });
      if (!order) throw new OrderSubmissionError("Pesanan tidak ditemukan.");
      if (order.method !== "transfer") throw new OrderSubmissionError("Pesanan ini menggunakan pembayaran tunai.");
      if (!["menunggu_pembayaran", "dp_terverifikasi", "selesai"].includes(order.status)) throw new OrderSubmissionError("Pesanan belum dapat menerima bukti pembayaran.");
      if (order.payments.some((payment) => payment.status === "menunggu")) throw new OrderSubmissionError("Bukti pembayaran sebelumnya masih menunggu verifikasi.");

      const settings = await getSettings();
      const totals = calculateOrderPrice({ lines: order.lines, needsDelivery: Boolean(order.addressText), zoneId: order.deliveryZoneId ?? undefined, extraDays: order.extraDays }, { ...settings, zones: order.deliveryZone ? [order.deliveryZone] : [] }, order);
      const paid = order.payments.filter((payment) => payment.status === "terverifikasi").reduce((sum, payment) => sum + payment.amount, 0);
      const penalty = order.returnRecord?.totalPenalty ?? 0;
      const outstanding = Math.max(0, totals.total + penalty - paid);
      if (!outstanding) throw new OrderSubmissionError("Tagihan pesanan sudah lunas.");
      const type = penalty > 0 && paid >= totals.total
        ? "denda"
        : order.scheme === "dp" && paid === 0
          ? "dp"
          : order.scheme === "dp"
            ? "pelunasan"
            : "lunas";
      const amount = type === "dp" ? Math.min(outstanding, totals.dp) : outstanding;
      const proofUrl = await savePaymentProof(file);
      await tx.payment.create({ data: { orderId, type, method: "transfer", amount, proofUrl } });
      await tx.order.update({ where: { id: orderId }, data: { status: "menunggu_verifikasi" } });
      return { ok: true as const };
    });
  } catch (error) {
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Bukti pembayaran gagal disimpan." };
  }
}

export async function saveIdentityDocument(form: FormData) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const, error: "Silakan masuk untuk menyimpan foto KTP." };
  const file = form.get("ktp");
  if (!(file instanceof File)) return { ok: false as const, error: "Pilih foto KTP terlebih dahulu." };
  if (!["image/jpeg", "image/png", "application/pdf"].includes(file.type)) return { ok: false as const, error: "Foto KTP harus JPG, PNG, atau PDF." };
  if (!file.size || file.size > 2 * 1024 * 1024) return { ok: false as const, error: "Ukuran foto KTP maksimal 2 MB." };
  try {
    const existing = await prisma.user.findUnique({ where: { id: session.user.id }, select: { identityDocumentKey: true } });
    if (existing?.identityDocumentKey) return { ok: true as const };
    const key = await saveIdentityDocumentFile(file);
    await prisma.user.updateMany({ where: { id: session.user.id, identityDocumentKey: null }, data: { identityDocumentKey: key } });
    return { ok: true as const };
  } catch (error) {
    console.error("Gagal menyimpan foto KTP:", error);
    return { ok: false as const, error: "Foto KTP gagal disimpan. Coba lagi." };
  }
}

export async function cancelOrder(orderId: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const, error: "Silakan masuk untuk membatalkan pesanan." };
  if (!z.string().cuid().safeParse(orderId).success) return { ok: false as const, error: "Pesanan tidak valid." };

  const order = await prisma.$transaction(async (tx) => {
    const current = await tx.order.findFirst({ where: { id: orderId, userId: session.user.id } });
    if (!current) return null;
    if (current.status !== "menunggu_jadwal" && current.status !== "menunggu_pembayaran") return false;
    const updated = await tx.order.updateMany({
      where: { id: orderId, userId: session.user.id, status: { in: ["menunggu_jadwal", "menunggu_pembayaran"] } },
      data: { status: "dibatalkan" },
    });
    return updated.count ? { code: current.code, email: current.customerEmail } : false;
  });
  if (order === null) return { ok: false as const, error: "Pesanan tidak ditemukan." };
  if (order === false) return { ok: false as const, error: "Pesanan ini sudah tidak bisa dibatalkan dari aplikasi." };
  await sendOrderNotification(order.email, order.code, "Pesanan dibatalkan", "Pesanan Anda telah dibatalkan sesuai permintaan.");
  return { ok: true as const };
}

export async function respondProposal(orderId: string, accept: boolean) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const, error: "Silakan masuk untuk merespons usulan." };
  if (!z.string().cuid().safeParse(orderId).success || typeof accept !== "boolean") {
    return { ok: false as const, error: "Respons usulan tidak valid." };
  }

  const scheduleSettings = accept ? await getSettings() : null;
  const result = await prisma.$transaction(async (tx) => {
    if (accept) await acquireScheduleLock(tx);
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findFirst({
      where: { id: orderId, userId: session.user.id, status: "menunggu_jadwal" },
      include: { proposals: { where: { status: "menunggu" }, orderBy: { createdAt: "desc" }, take: 1 } },
    });
    const proposal = order?.proposals[0];
    if (!order || !proposal) return { ok: false as const, error: "Tidak ada usulan jadwal yang menunggu respons." };
    if (accept && !isInstallDateAllowed(order.eventStart, proposal.installDate, scheduleSettings!)) return { ok: false as const, error: "Tanggal usulan berada di luar rentang pemasangan yang diizinkan." };
    if (accept && await hasInstallConflict(tx, proposal.installDate, order.id)) return { ok: false as const, error: "Tanggal usulan sudah bentrok dengan pemasangan lain." };

    await tx.scheduleProposal.update({
      where: { id: proposal.id },
      data: { status: accept ? "disetujui" : "ditolak" },
    });
    if (accept) {
      await tx.order.update({
        where: { id: order.id },
        data: {
          installDate: proposal.installDate,
          extraDays: proposal.extraDays,
          status: "menunggu_pembayaran",
          paymentDueAt: new Date(Date.now() + scheduleSettings!.dpDeadlineHours * 60 * 60 * 1000),
        },
      });
    }
    return { ok: true as const, code: order.code, email: order.customerEmail };
  });

  if (!result.ok) return result;
  await sendOrderNotification(result.email, result.code, accept ? "Jadwal pesanan disetujui" : "Usulan jadwal ditolak", accept ? "Anda telah menyetujui jadwal baru. Pesanan siap dibayar." : "Usulan jadwal ditolak. Admin akan menghubungi Anda.");
  return { ok: true as const };
}

// Admin
const orderIdSchema = z.string().cuid();
const activeInstallStatuses = ["menunggu_jadwal", "menunggu_pembayaran", "menunggu_verifikasi", "dp_terverifikasi", "lunas"] as const;

async function hasInstallConflict(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], installDate: Date, excludeOrderId: string) {
  const conflict = await tx.order.findFirst({
    where: {
      id: { not: excludeOrderId },
      status: { in: [...activeInstallStatuses] },
      installDate,
    },
    select: { id: true },
  });
  return Boolean(conflict);
}

async function acquireScheduleLock(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(71429361)::text`;
}

export async function approveSchedule(orderId: string) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat menyetujui jadwal." };
  if (!orderIdSchema.safeParse(orderId).success) return { ok: false as const, error: "Pesanan tidak valid." };
  const settings = await getSettings();
  try {
    const order = await prisma.$transaction(async (tx) => {
      await acquireScheduleLock(tx);
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, customerEmail: true, status: true, installDate: true, eventStart: true } });
      if (!order || order.status !== "menunggu_jadwal" || !order.installDate) throw new OrderSubmissionError("Pesanan tidak sedang menunggu persetujuan jadwal.");
      if (!isInstallDateAllowed(order.eventStart, order.installDate, settings)) throw new OrderSubmissionError("Tanggal pemasangan berada di luar rentang yang diizinkan.");
      if (await hasInstallConflict(tx, order.installDate, order.id)) throw new OrderSubmissionError("Tanggal pemasangan bentrok dengan pesanan lain.");
      await tx.order.update({ where: { id: order.id }, data: { status: "menunggu_pembayaran", paymentDueAt: new Date(Date.now() + settings.dpDeadlineHours * 60 * 60 * 1000) } });
      return order;
    });
    await sendOrderNotification(order.customerEmail, order.code, "Jadwal pesanan disetujui", `Jadwal pemasangan disetujui. Selesaikan pembayaran dalam ${settings.dpDeadlineHours} jam.`);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Jadwal gagal disetujui." };
  }
}

const proposalSchema = z.object({ installDate: isoDateSchema, extraDays: z.number().int().min(0).max(60), note: z.string().trim().min(3).max(500) });
export async function proposeSchedule(orderId: string, input: { installDate: ISODate; extraDays: number; note: string }) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat mengusulkan jadwal." };
  if (!orderIdSchema.safeParse(orderId).success) return { ok: false as const, error: "Pesanan tidak valid." };
  const parsed = proposalSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Usulan jadwal tidak valid." };
  const settings = await getSettings();
  try {
    const order = await prisma.$transaction(async (tx) => {
      await acquireScheduleLock(tx);
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, customerEmail: true, status: true, eventStart: true } });
      if (!order || order.status !== "menunggu_jadwal") throw new OrderSubmissionError("Pesanan tidak sedang menunggu jadwal.");
      const installDate = new Date(`${parsed.data.installDate}T00:00:00.000Z`);
      if (!isInstallDateAllowed(order.eventStart, installDate, settings)) throw new OrderSubmissionError("Tanggal usulan berada di luar rentang pemasangan yang diizinkan.");
      if (await hasInstallConflict(tx, installDate, order.id)) throw new OrderSubmissionError("Tanggal pemasangan bentrok dengan pesanan lain.");
      await tx.scheduleProposal.updateMany({ where: { orderId, status: "menunggu" }, data: { status: "ditolak" } });
      await tx.scheduleProposal.create({ data: { orderId, installDate, extraDays: parsed.data.extraDays, note: parsed.data.note } });
      return order;
    });
    await sendOrderNotification(order.customerEmail, order.code, "Usulan jadwal pesanan", `${parsed.data.note} Tanggal yang diusulkan: ${parsed.data.installDate}.`);
    return { ok: true as const };
  } catch (error) {
    console.error("Gagal menyimpan usulan jadwal:", error);
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Usulan jadwal gagal disimpan." };
  }
}

export async function verifyPayment(paymentId: string, accept: boolean) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat memverifikasi pembayaran." };
  if (!z.string().cuid().safeParse(paymentId).success || typeof accept !== "boolean") return { ok: false as const, error: "Pembayaran tidak valid." };
  try {
    const order = await prisma.$transaction(async (tx) => {
      const paymentReference = await tx.payment.findUnique({ where: { id: paymentId }, select: { orderId: true } });
      if (!paymentReference) throw new OrderSubmissionError("Pembayaran tidak ditemukan atau sudah diproses.");
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${paymentReference.orderId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { order: { include: { payments: true, returnRecord: true } } } });
      if (!payment || payment.status !== "menunggu") throw new OrderSubmissionError("Pembayaran tidak ditemukan atau sudah diproses.");
      if (payment.order.status !== "menunggu_verifikasi") throw new OrderSubmissionError("Pesanan tidak sedang menunggu verifikasi pembayaran.");
      await tx.payment.update({ where: { id: payment.id }, data: { status: accept ? "terverifikasi" : "ditolak" } });
      const alreadyPaid = payment.order.payments.filter((p) => p.id !== payment.id && p.status === "terverifikasi").reduce((sum, p) => sum + p.amount, 0);
      const verifiedTotal = alreadyPaid + (accept ? payment.amount : 0);
      const settings = await getSettings();
      const orderLines = await tx.orderLine.findMany({ where: { orderId: payment.orderId }, select: { price: true, qty: true } });
      const zone = payment.order.deliveryZoneId ? await tx.deliveryZone.findUnique({ where: { id: payment.order.deliveryZoneId } }) : null;
      const totals = calculateOrderPrice({ lines: orderLines, needsDelivery: Boolean(payment.order.addressText), zoneId: payment.order.deliveryZoneId ?? undefined, extraDays: payment.order.extraDays }, { ...settings, zones: zone ? [zone] : [] }, payment.order);
      const target = payment.order.scheme === "dp" ? totals.dp : totals.total;
      const status = payment.order.returnRecord
        ? "selesai"
        : !accept
          ? (alreadyPaid >= target ? "dp_terverifikasi" : "menunggu_pembayaran")
          : (verifiedTotal >= totals.total ? "lunas" : verifiedTotal >= target ? "dp_terverifikasi" : "menunggu_pembayaran");
      await tx.order.update({ where: { id: payment.orderId }, data: { status } });
      return { id: payment.orderId, code: payment.order.code, email: payment.order.customerEmail };
    });
    await sendOrderNotification(order.email, order.code, accept ? "Pembayaran terverifikasi" : "Bukti pembayaran perlu diperbaiki", accept ? "Pembayaran Anda telah diverifikasi." : "Bukti pembayaran ditolak. Silakan unggah ulang bukti yang jelas dan sesuai nominal tagihan.");
    if (accept) await emailNota(order.id);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Pembayaran gagal diproses." };
  }
}

// FR-38: status jalan otomatis; admin hanya bisa membatalkan atau menutup pesanan secara manual.
const manualStatusRules = {
  dibatalkan: ["menunggu_jadwal", "menunggu_pembayaran", "menunggu_verifikasi", "dp_terverifikasi", "lunas"],
  selesai: ["lunas"],
} as const;

export async function setOrderStatus(orderId: string, status: keyof typeof manualStatusRules) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat mengubah status pesanan." };
  if (!orderIdSchema.safeParse(orderId).success || !(status in manualStatusRules)) return { ok: false as const, error: "Perubahan status tidak valid." };
  const from = manualStatusRules[status];
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { code: true, customerEmail: true } });
  const updated = await prisma.order.updateMany({ where: { id: orderId, status: { in: [...from] } }, data: { status } });
  if (!order || !updated.count) return { ok: false as const, error: "Status pesanan ini tidak bisa diubah ke sana." };
  await sendOrderNotification(order.customerEmail, order.code, status === "dibatalkan" ? "Pesanan dibatalkan admin" : "Pesanan selesai", status === "dibatalkan" ? "Pesanan Anda dibatalkan oleh admin. Hubungi kami untuk informasi lebih lanjut." : "Terima kasih, pesanan Anda telah selesai.");
  return { ok: true as const };
}

export async function recordCashPayment(orderId: string, amount: number) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat mencatat pembayaran." };
  if (!orderIdSchema.safeParse(orderId).success || !Number.isSafeInteger(amount) || amount <= 0) return { ok: false as const, error: "Nominal pembayaran tidak valid." };
  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true, payments: true, returnRecord: true, deliveryZone: true } });
      if (!order || ["dibatalkan", "menunggu_jadwal"].includes(order.status)) throw new OrderSubmissionError("Pesanan belum dapat menerima pembayaran.");
      if (order.method !== "tunai") throw new OrderSubmissionError("Pesanan ini menggunakan pembayaran transfer.");
      const settings = await getSettings();
      const totals = calculateOrderPrice({ lines: order.lines, needsDelivery: Boolean(order.addressText), zoneId: order.deliveryZoneId ?? undefined, extraDays: order.extraDays }, { ...settings, zones: order.deliveryZone ? [order.deliveryZone] : [] }, order);
      const paid = order.payments.filter((p) => p.status === "terverifikasi").reduce((sum, p) => sum + p.amount, 0);
      const penalty = order.returnRecord?.totalPenalty ?? 0;
      const outstanding = Math.max(0, totals.total + penalty - paid);
      if (amount > outstanding) throw new OrderSubmissionError(`Nominal melebihi sisa tagihan ${outstanding}.`);
      const type = penalty > 0 && paid >= totals.total ? "denda" : (order.scheme === "dp" && paid === 0 && amount < totals.total ? "dp" : order.scheme === "dp" && paid > 0 ? "pelunasan" : "lunas");
      await tx.payment.create({ data: { orderId, type, method: "tunai", amount, status: "terverifikasi", note: "Dicatat admin sebagai pembayaran tunai." } });
      const newPaid = paid + amount;
      const target = order.scheme === "dp" ? totals.dp : totals.total;
      const status = order.returnRecord
        ? "selesai"
        : newPaid >= totals.total ? "lunas" : newPaid >= target ? "dp_terverifikasi" : order.status;
      if (status !== order.status) await tx.order.update({ where: { id: orderId }, data: { status } });
      return { code: order.code, email: order.customerEmail, status, changed: status !== order.status };
    });
    if (result.changed) await sendOrderNotification(result.email, result.code, "Status pembayaran diperbarui", `Pembayaran tercatat. Status pesanan sekarang ${result.status}.`);
    await emailNota(orderId);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Pembayaran tunai gagal dicatat." };
  }
}

export async function recordReturn(orderId: string, damaged: { itemId: string; qty: number }[]) {
  if (!await getAdminSession()) return { ok: false as const, error: "Hanya admin yang dapat mencatat pengembalian." };
  const parsed = z.object({ itemId: z.string().cuid(), qty: z.number().int().min(1).max(100000) }).array().max(200).safeParse(damaged);
  if (!orderIdSchema.safeParse(orderId).success || !parsed.success) return { ok: false as const, error: "Data pengembalian tidak valid." };
  if (new Set(parsed.data.map((d) => d.itemId)).size !== parsed.data.length) return { ok: false as const, error: "Barang rusak tercatat lebih dari sekali." };
  try {
    const orderInfo = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true, returnRecord: true, payments: true } });
      if (!order || !["dp_terverifikasi", "lunas"].includes(order.status)) throw new OrderSubmissionError("Pesanan belum memenuhi syarat pengembalian.");
      if (order.returnRecord) throw new OrderSubmissionError("Pengembalian pesanan ini sudah pernah dicatat.");
      const packageIds = order.lines.flatMap((line) => line.packageId ? [line.packageId] : []);
      const contents = await tx.packageItem.findMany({ where: { packageId: { in: packageIds } }, select: { packageId: true, itemId: true, qty: true } });
      const rented = new Map<string, number>();
      for (const line of order.lines) {
        if (line.kind === "item" && line.itemId) rented.set(line.itemId, (rented.get(line.itemId) ?? 0) + line.qty);
        if (line.kind === "package" && line.packageId) for (const content of contents.filter((c) => c.packageId === line.packageId)) rented.set(content.itemId, (rented.get(content.itemId) ?? 0) + content.qty * line.qty);
      }
      for (const line of parsed.data) if (!rented.has(line.itemId) || line.qty > (rented.get(line.itemId) ?? 0)) throw new OrderSubmissionError("Jumlah rusak melebihi jumlah barang yang disewa.");
      for (const itemId of parsed.data.map((damage) => damage.itemId).sort()) {
        await tx.$queryRaw`SELECT "id" FROM "Item" WHERE "id" = ${itemId} FOR UPDATE`;
      }
      const items = parsed.data.length ? await tx.item.findMany({ where: { id: { in: parsed.data.map((d) => d.itemId) } }, select: { id: true, replacementPrice: true, stock: true } }) : [];
      if (items.length !== parsed.data.length) throw new OrderSubmissionError("Barang pengembalian tidak ditemukan.");
      const itemById = new Map(items.map((item) => [item.id, item]));
      for (const damage of parsed.data) {
        const item = itemById.get(damage.itemId);
        if (!item || damage.qty > item.stock) throw new OrderSubmissionError("Jumlah barang rusak melebihi stok yang tercatat.");
      }
      const priceById = new Map(items.map((item) => [item.id, item.replacementPrice]));
      const totalPenalty = calculatePenalty(parsed.data.map((damage) => ({ replacementPrice: priceById.get(damage.itemId) ?? 0, damagedQty: damage.qty })));
      await tx.returnRecord.create({ data: {
        orderId,
        totalPenalty,
        note: totalPenalty ? "Denda barang rusak atau hilang" : "Semua barang kembali dengan baik",
        damages: { create: parsed.data.map((damage) => ({ itemId: damage.itemId, qty: damage.qty, penaltyAmount: (priceById.get(damage.itemId) ?? 0) * damage.qty })) },
      } });
      for (const damage of parsed.data) {
        await tx.item.update({ where: { id: damage.itemId }, data: { stock: { decrement: damage.qty } } });
      }
      await tx.order.update({ where: { id: orderId }, data: { status: "selesai" } });
      return { code: order.code, email: order.customerEmail, totalPenalty };
    });
    await sendOrderNotification(orderInfo.email, orderInfo.code, "Pengembalian pesanan dicatat", orderInfo.totalPenalty ? `Pengembalian dicatat dengan denda ${orderInfo.totalPenalty.toLocaleString("id-ID")} rupiah.` : "Pengembalian dicatat tanpa denda.");
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Pengembalian gagal dicatat." };
  }
}

const settingsFormSchema = z.object({
  dpPercent: z.number().int().min(0).max(100),
  dpDeadlineHours: z.number().int().min(1).max(720),
  extraDayRate: z.number().int().min(0),
  minDaysBefore: z.number().int().min(0).max(30),
  maxDaysBefore: z.number().int().min(1).max(60),
  pickupAddress: z.string().trim().min(5).max(500),
  zones: z.array(z.object({
    id: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    maxKm: z.number().int().min(1).max(1000),
    fee: z.number().int().min(0),
  })).min(1).max(50),
  bankAccounts: z.array(z.object({
    bank: z.string().trim().min(1).max(60),
    number: z.string().trim().min(3).max(60),
    holder: z.string().trim().min(1).max(100),
  })).min(1).max(20),
}).superRefine((value, ctx) => {
  if (value.maxDaysBefore < value.minDaysBefore) {
    ctx.addIssue({ code: "custom", path: ["maxDaysBefore"], message: "Batas maksimal hari pemasangan harus sama atau lebih besar dari batas minimal." });
  }
  const ids = new Set<string>();
  value.zones.forEach((zone, index) => {
    if (ids.has(zone.id)) ctx.addIssue({ code: "custom", path: ["zones", index, "id"], message: "ID zona harus unik." });
    ids.add(zone.id);
  });
  const bankKeys = new Set<string>();
  value.bankAccounts.forEach((account, index) => {
    const key = `${account.bank.toLowerCase()}:${account.number}`;
    if (bankKeys.has(key)) ctx.addIssue({ code: "custom", path: ["bankAccounts", index], message: "Rekening yang sama tidak boleh dicatat dua kali." });
    bankKeys.add(key);
  });
});

export async function saveSettings(form: FormData) {
  const session = await getAdminSession();
  if (!session) return { ok: false as const, error: "Hanya admin yang dapat mengubah pengaturan toko." };

  let zones: unknown;
  let bankAccounts: unknown;
  try {
    zones = JSON.parse(String(form.get("zones") ?? ""));
    bankAccounts = JSON.parse(String(form.get("bankAccounts") ?? ""));
  } catch {
    return { ok: false as const, error: "Data zona atau rekening tidak valid." };
  }

  const parsed = settingsFormSchema.safeParse({
    dpPercent: Number(form.get("dpPercent")),
    dpDeadlineHours: Number(form.get("dpDeadlineHours")),
    extraDayRate: Number(form.get("extraDayRate")),
    minDaysBefore: Number(form.get("minDaysBefore")),
    maxDaysBefore: Number(form.get("maxDaysBefore")),
    pickupAddress: form.get("pickupAddress"),
    zones,
    bankAccounts,
  });
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Pengaturan tidak valid." };
  const value = parsed.data;

  try {
    await prisma.$transaction(async (tx) => {
      await tx.settings.upsert({
        where: { id: "main" },
        create: {
          id: "main",
          dpPercent: value.dpPercent,
          dpDeadlineHours: value.dpDeadlineHours,
          extraDayRate: value.extraDayRate,
          minDaysBefore: value.minDaysBefore,
          maxDaysBefore: value.maxDaysBefore,
          pickupAddress: value.pickupAddress,
        },
        update: {
          dpPercent: value.dpPercent,
          dpDeadlineHours: value.dpDeadlineHours,
          extraDayRate: value.extraDayRate,
          minDaysBefore: value.minDaysBefore,
          maxDaysBefore: value.maxDaysBefore,
          pickupAddress: value.pickupAddress,
        },
      });

      const zoneIds = value.zones.map((zone) => zone.id);
      for (const zone of value.zones) {
        await tx.deliveryZone.upsert({ where: { id: zone.id }, create: zone, update: zone });
      }
      const removedZones = await tx.deliveryZone.findMany({ where: { id: { notIn: zoneIds } }, select: { id: true } });
      for (const zone of removedZones) {
        const referenced = await tx.order.count({ where: { deliveryZoneId: zone.id } });
        if (referenced) throw new OrderSubmissionError("Zona yang sudah dipakai pesanan lama tidak dapat dihapus.");
        await tx.deliveryZone.delete({ where: { id: zone.id } });
      }

      await tx.bankAccount.updateMany({ where: { isActive: true }, data: { isActive: false } });
      for (const account of value.bankAccounts) {
        const existing = await tx.bankAccount.findFirst({ where: { bank: account.bank, number: account.number }, select: { id: true } });
        if (existing) {
          await tx.bankAccount.update({ where: { id: existing.id }, data: { ...account, isActive: true } });
        } else {
          await tx.bankAccount.create({ data: { ...account, isActive: true } });
        }
      }
    });
    return { ok: true as const };
  } catch (error) {
    console.error("Gagal menyimpan pengaturan:", error);
    return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Pengaturan gagal disimpan." };
  }
}

const itemFormSchema = z.object({
  id: z.string().max(100),
  name: z.string().trim().min(2).max(120),
  category: z.enum(["tenda", "kursi", "meja", "lighting", "dekorasi", "prasmanan"]),
  unit: z.enum(["unit", "set", "m2"]),
  price: z.number().int().min(0).max(2_000_000_000),
  stock: z.number().int().min(0).max(1_000_000),
  replacementPrice: z.number().int().min(0).max(2_000_000_000),
  spec: z.string().trim().max(300),
  description: z.string().trim().max(2000),
});

const packageFormSchema = z.object({
  id: z.string().max(100),
  name: z.string().trim().min(2).max(120),
  guestCapacity: z.number().int().min(1).max(100_000),
  price: z.number().int().min(0).max(2_000_000_000),
  description: z.string().trim().max(2000),
  contents: z.array(z.object({ itemId: z.string().trim().min(1).max(100), qty: z.number().int().min(1).max(100_000) })).min(1).max(100),
}).superRefine((value, ctx) => {
  const ids = new Set<string>();
  value.contents.forEach((content, index) => {
    if (ids.has(content.itemId)) ctx.addIssue({ code: "custom", path: ["contents", index], message: "Barang yang sama hanya boleh muncul sekali di isi paket." });
    ids.add(content.itemId);
  });
});

function slugBase(name: string) {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || randomUUID();
}

async function uniqueSlug(model: "item" | "package", base: string) {
  let slug = base;
  let suffix = 2;
  while (model === "item"
    ? await prisma.item.findUnique({ where: { slug }, select: { id: true } })
    : await prisma.package.findUnique({ where: { slug }, select: { id: true } })) {
    slug = `${base}-${suffix++}`;
  }
  return slug;
}

export async function saveItem(form: FormData) {
  const session = await getAdminSession();
  if (!session) return { ok: false as const, error: "Hanya admin yang dapat mengubah barang dan paket." };

  const id = String(form.get("id") ?? "");
  const contentsText = form.get("contents");
  if (contentsText !== null) {
    let contents: unknown;
    try {
      contents = JSON.parse(String(contentsText));
    } catch {
      return { ok: false as const, error: "Daftar isi paket tidak valid." };
    }

    const parsed = packageFormSchema.safeParse({
      id,
      name: form.get("name"),
      guestCapacity: Number(form.get("guestCapacity")),
      price: Number(form.get("price")),
      description: form.get("description") ?? "",
      contents,
    });
    if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Data paket tidak valid." };
    const value = parsed.data;
    const itemCount = await prisma.item.count({ where: { id: { in: value.contents.map((line) => line.itemId) } } });
    if (itemCount !== value.contents.length) return { ok: false as const, error: "Ada barang isi paket yang tidak ditemukan." };

    try {
      await prisma.$transaction(async (tx) => {
        if (value.id) {
          await tx.$queryRaw`SELECT "id" FROM "Package" WHERE "id" = ${value.id} FOR UPDATE`;
        }
        const existing = value.id ? await tx.package.findUnique({ where: { id: value.id }, select: { id: true, slug: true } }) : null;
        if (value.id && !existing) throw new OrderSubmissionError("Paket yang akan diubah tidak ditemukan.");
        if (existing) {
          const currentContents = await tx.packageItem.findMany({ where: { packageId: existing.id }, select: { itemId: true, qty: true }, orderBy: { itemId: "asc" } });
          const requestedContents = [...value.contents].sort((a, b) => a.itemId.localeCompare(b.itemId));
          const contentsChanged = currentContents.length !== requestedContents.length
            || currentContents.some((line, index) => line.itemId !== requestedContents[index]?.itemId || line.qty !== requestedContents[index]?.qty);
          if (contentsChanged) {
            const activeOrderLine = await tx.orderLine.findFirst({
              where: { packageId: existing.id, order: { status: { in: [...activeInstallStatuses] } } },
              select: { id: true },
            });
            if (activeOrderLine) throw new OrderSubmissionError("Isi paket tidak dapat diubah selama masih ada pesanan aktif yang menggunakan paket ini.");
          }
        }
        const slug = existing?.slug ?? await uniqueSlug("package", slugBase(value.name));
        const pkg = existing
          ? await tx.package.update({ where: { id: existing.id }, data: { name: value.name, slug, description: value.description, guestCapacity: value.guestCapacity, price: value.price } })
          : await tx.package.create({ data: { name: value.name, slug, description: value.description, guestCapacity: value.guestCapacity, price: value.price } });
        await tx.packageItem.deleteMany({ where: { packageId: pkg.id } });
        await tx.packageItem.createMany({ data: value.contents.map((line) => ({ packageId: pkg.id, itemId: line.itemId, qty: line.qty })) });
      });
      return { ok: true as const };
    } catch (error) {
      console.error("Gagal menyimpan paket:", error);
      return { ok: false as const, error: error instanceof OrderSubmissionError ? error.message : "Paket gagal disimpan." };
    }
  }

  const parsed = itemFormSchema.safeParse({
    id,
    name: form.get("name"),
    category: form.get("category"),
    unit: form.get("unit"),
    price: Number(form.get("price")),
    stock: Number(form.get("stock")),
    replacementPrice: Number(form.get("replacementPrice")),
    spec: form.get("spec") ?? "",
    description: form.get("description") ?? "",
  });
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Data barang tidak valid." };
  const value = parsed.data;
  const file = form.get("image");
  let image: string | undefined;
  if (file instanceof File && file.size > 0) {
    try {
      image = await saveItemImage(file);
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "Foto barang tidak valid." };
    }
  }

  try {
    const existing = value.id ? await prisma.item.findUnique({ where: { id: value.id }, select: { id: true, slug: true } }) : null;
    if (value.id && !existing) return { ok: false as const, error: "Barang yang akan diubah tidak ditemukan." };
    const slug = existing?.slug ?? await uniqueSlug("item", slugBase(value.name));
    const { id, ...data } = value;
    void id;
    if (existing) {
      await prisma.item.update({ where: { id: existing.id }, data: { ...data, slug, ...(image ? { image } : {}) } });
    } else {
      await prisma.item.create({ data: { ...data, slug, image: image ?? null } });
    }
    return { ok: true as const };
  } catch (error) {
    console.error("Gagal menyimpan barang:", error);
    return { ok: false as const, error: "Barang gagal disimpan." };
  }
}

export async function deleteCatalogEntry(kind: "item" | "package", id: string) {
  const session = await getAdminSession();
  if (!session) return { ok: false as const, error: "Hanya admin yang dapat menghapus barang atau paket." };
  if (!z.enum(["item", "package"]).safeParse(kind).success || !z.string().min(1).max(100).safeParse(id).success) {
    return { ok: false as const, error: "Data yang akan dihapus tidak valid." };
  }

  try {
    if (kind === "item") {
      const [item, orderLines, packageContents, returnDamages] = await Promise.all([
        prisma.item.findUnique({ where: { id }, select: { id: true } }),
        prisma.orderLine.count({ where: { itemId: id } }),
        prisma.packageItem.count({ where: { itemId: id } }),
        prisma.returnDamage.count({ where: { itemId: id } }),
      ]);
      if (!item) return { ok: false as const, error: "Barang tidak ditemukan." };
      if (orderLines || packageContents || returnDamages) {
        return { ok: false as const, error: "Barang sudah digunakan di pesanan atau paket, jadi tidak dapat dihapus." };
      }
      await prisma.item.delete({ where: { id } });
    } else {
      const [pkg, orderLines] = await Promise.all([
        prisma.package.findUnique({ where: { id }, select: { id: true } }),
        prisma.orderLine.count({ where: { packageId: id } }),
      ]);
      if (!pkg) return { ok: false as const, error: "Paket tidak ditemukan." };
      if (orderLines) return { ok: false as const, error: "Paket sudah digunakan di pesanan dan tidak dapat dihapus." };
      await prisma.package.delete({ where: { id } });
    }
    return { ok: true as const };
  } catch (error) {
    console.error("Gagal menghapus data katalog:", error);
    return { ok: false as const, error: "Data gagal dihapus." };
  }
}

export async function submitOrder(input: SubmitOrderInput) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false as const, error: "Silakan masuk sebelum mengajukan pesanan." };
  const identity = await prisma.user.findUnique({ where: { id: session.user.id }, select: { identityDocumentKey: true } });
  if (!identity?.identityDocumentKey) return { ok: false as const, error: "Simpan foto KTP terlebih dahulu sebelum mengajukan pesanan." };
  const parsed = submitOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Data checkout tidak valid." };
  const validated = parsed.data;
  const priceSettings = await getSettings();
  if (validated.eventStart < todayISO()) return { ok: false as const, error: "Tanggal acara tidak boleh berada di masa lalu." };
  if (validated.installDate && !isInstallDateAllowed(validated.eventStart, validated.installDate, priceSettings)) {
    return { ok: false as const, error: "Tanggal pemasangan harus berada dalam rentang yang diizinkan sebelum acara." };
  }
  if (validated.prasmanan?.pickupDate && validated.prasmanan.pickupDate < todayISO()) return { ok: false as const, error: "Tanggal pengambilan alat prasmanan tidak boleh berada di masa lalu." };

  try {
    const result = await prisma.$transaction(async (tx) => {
      const orderLines: PersistedOrderLine[] = [];
      const stockItemIds = new Set<string>();
      const stockItemNames = new Map<string, string>();
      const packageContents = new Map<string, { itemId: string; qty: number }[]>();
      let hasTent = false;
      let hasPrasmanan = false;
      let requiresDelivery = false;

      // Kunci paket dalam urutan konsisten agar komposisi tidak berubah di tengah checkout.
      const packageIds = validated.lines.filter((line) => line.kind === "package").map((line) => line.id).sort();
      for (const packageId of packageIds) {
        await tx.$queryRaw`SELECT "id" FROM "Package" WHERE "id" = ${packageId} FOR UPDATE`;
      }

      for (const line of validated.lines) {
        if (line.kind === "item") {
          const item = await tx.item.findUnique({ where: { id: line.id }, select: { id: true, name: true, price: true, category: true } });
          if (!item) throw new OrderSubmissionError("Barang di keranjang tidak ditemukan.");
          if (item.category === "tenda") hasTent = true;
          if (item.category === "prasmanan") hasPrasmanan = true;
          else requiresDelivery = true;
          orderLines.push({ kind: "item" as const, itemId: item.id, qty: line.qty, price: item.price });
          stockItemIds.add(item.id);
          stockItemNames.set(item.id, item.name);
        } else {
          const pkg = await tx.package.findUnique({
            where: { id: line.id },
            select: { id: true, price: true, contents: { select: { itemId: true, qty: true, item: { select: { name: true, category: true } } } } },
          });
          if (!pkg) throw new OrderSubmissionError("Paket di keranjang tidak ditemukan.");
          orderLines.push({ kind: "package" as const, packageId: pkg.id, qty: line.qty, price: pkg.price });
          const contents = pkg.contents.map(({ itemId, qty }) => ({ itemId, qty }));
          packageContents.set(pkg.id, contents);
          for (const content of pkg.contents) {
            stockItemIds.add(content.itemId);
            stockItemNames.set(content.itemId, content.item.name);
            if (content.item.category === "tenda") hasTent = true;
            if (content.item.category === "prasmanan") hasPrasmanan = true;
            else requiresDelivery = true;
          }
        }
      }

      if (hasTent && !validated.installDate) throw new OrderSubmissionError("Pilih tanggal pemasangan untuk pesanan yang mencakup tenda.");
      if (hasPrasmanan && !validated.prasmanan) throw new OrderSubmissionError("Pilih cara pengiriman atau pengambilan alat prasmanan.");
      if (!hasPrasmanan && validated.prasmanan) throw new OrderSubmissionError("Data prasmanan tidak cocok dengan barang yang dipesan.");
      if (validated.prasmanan?.mode === "antar") requiresDelivery = true;
      const deliveryAddress = requiresDelivery ? validated.address : undefined;
      if (requiresDelivery && !deliveryAddress) throw new OrderSubmissionError("Alamat dan zona pengiriman wajib diisi untuk barang yang perlu diantar.");

      // NFR-12: satu pemasangan tenda per tanggal, dicek ulang di server (bukan hanya disembunyikan di kalender).
      if (validated.installDate) {
        await acquireScheduleLock(tx);
        if (await hasInstallConflict(tx, toDate(validated.installDate), "")) throw new OrderSubmissionError("Tanggal pemasangan sudah dipakai pesanan lain. Pilih tanggal lain.");
      }

      // Kunci semua barang yang dibutuhkan dalam urutan konsisten agar checkout bersamaan
      // untuk stok yang sama tidak sama-sama lolos dari pemeriksaan ketersediaan.
      for (const itemId of [...stockItemIds].sort()) {
        await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Item" WHERE "id" = ${itemId} FOR UPDATE`;
      }

      const demand = new Map<string, number>();
      const addDemand = (itemId: string, qty: number) => demand.set(itemId, (demand.get(itemId) ?? 0) + qty);
      for (const line of validated.lines) {
        if (line.kind === "item") {
          addDemand(line.id, line.qty);
        } else {
          for (const content of packageContents.get(line.id) ?? []) {
            addDemand(content.itemId, content.qty * line.qty);
          }
        }
      }

      const window = rentalWindow({
        eventStart: validated.eventStart,
        installDate: validated.installDate,
        teardownDate: addDays(validated.eventEnd, 1),
        prasmanan: validated.prasmanan?.mode === "ambil" ? validated.prasmanan : undefined,
      });
      const availability = await getAvailability(window.from, window.to);
      for (const [itemId, qty] of demand) {
        if ((availability[itemId] ?? 0) < qty) {
          throw new OrderSubmissionError(`Stok ${stockItemNames.get(itemId) ?? "barang"} tidak cukup untuk tanggal tersebut.`);
        }
      }

      let deliveryZoneId: string | undefined;
      let deliveryZone: { id: string; name: string; maxKm: number; fee: number } | undefined;
      if (deliveryAddress) {
        deliveryZone = await tx.deliveryZone.findUnique({ where: { id: deliveryAddress.zoneId }, select: { id: true, name: true, maxKm: true, fee: true } }) ?? undefined;
        if (!deliveryZone) throw new OrderSubmissionError("Zona pengiriman belum tersedia. Jalankan seed data zona terlebih dahulu.");
        deliveryZoneId = deliveryZone.id;
      }

      const price = calculatePrice({
        lines: orderLines,
        needsDelivery: requiresDelivery,
        zoneId: deliveryZoneId,
        extraDays: 0,
      }, { ...priceSettings, zones: deliveryZone ? [deliveryZone] : [] });

      const code = `PDM-${validated.eventStart.slice(2, 4)}${validated.eventStart.slice(5, 7)}-${randomInt(100000, 1000000)}`;
      const order = await tx.order.create({
        data: {
          code,
          userId: session.user.id,
          status: validated.installDate ? "menunggu_jadwal" : "menunggu_pembayaran",
          customerName: session.user.name,
          customerPhone: validated.customerPhone,
          customerEmail: session.user.email,
          eventStart: toDate(validated.eventStart),
          eventEnd: toDate(validated.eventEnd),
          installDate: validated.installDate ? toDate(validated.installDate) : undefined,
          teardownDate: toDate(addDays(validated.eventEnd, 1)),
          prasmananMode: validated.prasmanan?.mode,
          prasmananPickupDate: validated.prasmanan?.pickupDate ? toDate(validated.prasmanan.pickupDate) : undefined,
          prasmananReturnDate: validated.prasmanan?.returnDate ? toDate(validated.prasmanan.returnDate) : undefined,
          addressText: deliveryAddress?.text,
          addressNote: deliveryAddress?.note,
          deliveryZoneId,
          deliveryFeeAtOrder: price.deliveryFee,
          extraDayRateAtOrder: priceSettings.extraDayRate,
          dpPercentAtOrder: priceSettings.dpPercent,
          scheme: validated.scheme,
          method: validated.method,
          paymentDueAt: validated.installDate ? undefined : new Date(Date.now() + priceSettings.dpDeadlineHours * 60 * 60 * 1000),
        },
        select: { id: true, code: true },
      });

      await tx.orderLine.createMany({
        data: orderLines.map((line) => ({ ...line, orderId: order.id })),
      });

      return { ...order, price };
    });

    await sendOrderNotification(session.user.email, result.code, "Pesanan Panderman diterima", "Pesanan Anda berhasil diajukan dan tercatat. Admin akan meninjau jadwal pemasangan bila diperlukan.");
    return {
      ok: true as const,
      orderId: result.id,
      code: result.code,
      price: result.price,
      teardownDate: addDays(validated.eventEnd, 1),
    };
  } catch (error) {
    console.error("Gagal menyimpan pesanan:", error);
    return {
      ok: false as const,
      error: error instanceof OrderSubmissionError ? error.message : "Pesanan gagal disimpan. Silakan coba lagi.",
    };
  }
}
