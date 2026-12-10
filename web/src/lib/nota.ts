import "server-only";
import { getAllItems, getOrder, getPackages, getSettings } from "@/lib/data";
import { rupiah, tanggal } from "@/lib/format";
import { orderSummary } from "@/lib/order-utils";
import { createTextPdf } from "@/lib/pdf-document";

/** Nota PDF (FR-29). Akses mengikuti getOrder: hanya pemilik pesanan atau admin. */
export async function buildNotaPdf(orderId: string) {
  const order = await getOrder(orderId);
  if (!order) return null;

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

  return { order, lunas: summary.outstanding === 0, pdf: createTextPdf(lines) };
}
