import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getSettings } from "@/lib/data";
import { prisma } from "@/lib/prisma";
import { calculateOrderPrice } from "@/lib/pricing";

function csvCell(value: string | number) {
  let text = String(value);
  if (/^[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user.role !== "admin") return NextResponse.json({ error: "Tidak diizinkan." }, { status: 403 });

  const month = new URL(request.url).searchParams.get("bulan") ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: "Bulan laporan tidak valid." }, { status: 400 });
  const from = new Date(`${month}-01T00:00:00.000Z`);
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  const [orders, settings] = await Promise.all([
    prisma.order.findMany({
      where: { createdAt: { gte: from, lt: to } },
      include: { lines: true, payments: { where: { status: "terverifikasi" } }, returnRecord: true, deliveryZone: true },
      orderBy: { createdAt: "asc" },
    }),
    getSettings(),
  ]);

  const rows: (string | number)[][] = [["Nomor pesanan", "Nama penyewa", "Status", "Tanggal acara", "Total", "Sudah dibayar", "Denda", "Sisa tagihan"]];
  for (const order of orders) {
    const price = calculateOrderPrice({
      lines: order.lines,
      needsDelivery: Boolean(order.addressText),
      zoneId: order.deliveryZoneId ?? undefined,
      extraDays: order.extraDays,
    }, { ...settings, zones: order.deliveryZone ? [order.deliveryZone] : [] }, order);
    const paid = order.payments.reduce((sum, payment) => sum + payment.amount, 0);
    const penalty = order.returnRecord?.totalPenalty ?? 0;
    rows.push([
      order.code,
      order.customerName,
      order.status,
      order.eventStart.toISOString().slice(0, 10),
      price.total,
      paid,
      penalty,
      Math.max(0, price.total + penalty - paid),
    ]);
  }

  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="panderman-laporan-${month}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
