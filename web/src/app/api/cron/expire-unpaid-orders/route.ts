import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendOrderNotification } from "@/lib/email";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET belum dikonfigurasi." }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Tidak diizinkan." }, { status: 401 });

  const expired = await prisma.order.findMany({
    where: {
      status: "menunggu_pembayaran",
      paymentDueAt: { lte: new Date() },
      payments: { none: { status: "terverifikasi" } },
    },
    select: { id: true, code: true, customerEmail: true },
  });
  let cancelled = 0;
  for (const order of expired) {
    const result = await prisma.order.updateMany({
      where: {
        id: order.id,
        status: "menunggu_pembayaran",
        paymentDueAt: { lte: new Date() },
        payments: { none: { status: "terverifikasi" } },
      },
      data: { status: "dibatalkan" },
    });
    if (!result.count) continue;
    cancelled += 1;
    await sendOrderNotification(order.customerEmail, order.code, "Pesanan dibatalkan otomatis", "Batas waktu pembayaran telah berakhir. Hubungi admin jika Anda masih ingin menyewa.");
  }
  return NextResponse.json({ cancelled });
}
