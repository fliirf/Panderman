import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendOrderNotification } from "@/lib/email";

// FR-28: pengingat pelunasan sekali per pesanan, mulai H-3 sebelum acara.
const REMIND_DAYS_BEFORE = 3;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET belum dikonfigurasi." }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Tidak diizinkan." }, { status: 401 });

  const limit = new Date(Date.now() + REMIND_DAYS_BEFORE * 24 * 60 * 60 * 1000);
  const due = await prisma.order.findMany({
    where: { status: "dp_terverifikasi", reminderSentAt: null, eventStart: { lte: limit, gte: new Date(new Date().toISOString().slice(0, 10)) } },
    select: { id: true, code: true, customerEmail: true, eventStart: true },
  });

  let sent = 0;
  for (const order of due) {
    const claimed = await prisma.order.updateMany({ where: { id: order.id, reminderSentAt: null }, data: { reminderSentAt: new Date() } });
    if (!claimed.count) continue;
    sent += 1;
    const tanggal = order.eventStart.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    await sendOrderNotification(order.customerEmail, order.code, "Pengingat pelunasan", `Acara Anda tanggal ${tanggal}. Sisa pelunasan dapat dibayar lewat transfer di halaman pesanan, atau tunai saat pemasangan/pengambilan.`);
  }
  return NextResponse.json({ sent });
}
