import { NextResponse } from "next/server";
import { getAllItems, getOrder, getPackages, getSettings } from "@/lib/data";
import { tanggal, rupiah } from "@/lib/format";
import { orderSummary } from "@/lib/order-utils";
import { createTextPdf } from "@/lib/pdf-document";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await getOrder(id);
  if (!order) return NextResponse.json({ error: "Nota tidak ditemukan." }, { status: 404 });

  const [items, packages, settings] = await Promise.all([getAllItems(), getPackages(), getSettings()]);
  const summary = orderSummary(order, items, packages, settings);
  const lines = [
    "PANDERMAN - NOTA PESANAN",
    `Nomor pesanan: ${order.code}`,
    `Status pembayaran: ${summary.outstanding === 0 ? "Lunas" : "Belum lunas"}`,
    `Tanggal dibuat: ${tanggal(order.createdAt.slice(0, 10))}`,
    "",
    "PENYEWA",
    `Nama: ${order.customer.name}`,
    `Telepon: ${order.customer.phone}`,
    ...(order.address ? [`Alamat: ${order.address.text}`] : []),
    "",
    "JADWAL",
    `Acara: ${tanggal(order.eventStart)}${order.eventEnd !== order.eventStart ? ` - ${tanggal(order.eventEnd)}` : ""}`,
    ...(order.installDate ? [`Pemasangan: ${tanggal(order.installDate)}`] : []),
    `Pembongkaran: ${tanggal(order.teardownDate)}`,
    "",
    "RINCIAN BARANG",
    ...summary.lines.map((line) => `${line.name} | ${line.qty} | ${rupiah(line.price)} | ${rupiah(line.price * line.qty)}`),
    "",
    `Subtotal: ${rupiah(summary.price.subtotal)}`,
    `Ongkir dan pemasangan: ${rupiah(summary.price.deliveryFee)}`,
    ...(summary.price.extraDaysFee ? [`Tambahan hari: ${rupiah(summary.price.extraDaysFee)}`] : []),
    ...(summary.penalty ? [`Denda: ${rupiah(summary.penalty)}`] : []),
    `Total: ${rupiah(summary.price.total + summary.penalty)}`,
    `Dibayar: ${rupiah(summary.paid)}`,
    `Sisa tagihan: ${rupiah(summary.outstanding)}`,
    "",
    summary.outstanding === 0 ? "Terima kasih, pembayaran lunas." : "Sisa tagihan dibayar saat pemasangan/pengambilan.",
  ];

  const pdf = createTextPdf(lines);
  return new NextResponse(pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="nota-${order.code}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
