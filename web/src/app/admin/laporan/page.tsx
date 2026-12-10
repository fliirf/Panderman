import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Card } from "@/components/order-parts";
import { PageHeader, StatusBadge } from "@/components/shared";
import { itemQuantities } from "@/lib/booking";
import { getAllItems, getOrders, getPackages, getSettings } from "@/lib/data";
import { rupiah, tanggalPendek } from "@/lib/format";
import { orderSummary } from "@/lib/order-utils";

export const metadata = { title: "Laporan" };

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

export default function LaporanPage({ searchParams }: PageProps<"/admin/laporan">) {
  return (
    <>
      <PageHeader title="Laporan" description="Ringkasan pesanan, pembayaran, dan barang yang paling banyak disewa." />
      <Suspense fallback={<div className="min-h-96 animate-pulse rounded-2xl bg-muted/30" />}>
        <LaporanData searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function LaporanData({ searchParams }: Pick<PageProps<"/admin/laporan">, "searchParams">) {
  const params = await searchParams;
  // The default report month depends on the request date, not the prerender time.
  await connection();
  const month = typeof params.bulan === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.bulan) ? params.bulan : currentMonth();
  const [orders, items, packages, settings] = await Promise.all([getOrders(), getAllItems(), getPackages(), getSettings()]);
  const monthlyOrders = orders.filter((order) => order.createdAt.slice(0, 7) === month);
  const nonCancelledOrders = monthlyOrders.filter((order) => order.status !== "dibatalkan");
  const verifiedPayments = orders.flatMap((order) => order.payments
    .filter((payment) => payment.status === "terverifikasi" && payment.createdAt.slice(0, 7) === month)
    .map((payment) => ({ order, payment })));
  const revenue = verifiedPayments.reduce((sum, row) => sum + row.payment.amount, 0);
  const outstanding = nonCancelledOrders.reduce((sum, order) => sum + orderSummary(order, items, packages, settings).outstanding, 0);
  const booked = new Map<string, number>();
  for (const order of nonCancelledOrders) {
    for (const [itemId, qty] of itemQuantities(order.lines, packages)) booked.set(itemId, (booked.get(itemId) ?? 0) + qty);
  }
  const popularItems = [...booked.entries()]
    .map(([itemId, qty]) => ({ item: items.find((entry) => entry.id === itemId), qty }))
    .filter((entry): entry is { item: (typeof items)[number]; qty: number } => Boolean(entry.item))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 5);
  const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="space-y-1.5 text-sm"><span className="text-muted-foreground">Bulan laporan</span><input type="month" name="bulan" defaultValue={month} className="block h-10 rounded-full border bg-card px-4" /></label>
        <button className="h-10 rounded-full bg-pine px-5 text-sm font-medium text-pine-foreground">Tampilkan</button>
        </form>
        <span className="text-sm text-muted-foreground">{monthLabel}</span>
        <Link href={`/api/admin/reports?bulan=${month}`} className="rounded-full border px-5 py-2 text-sm font-medium">Unduh CSV</Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card title="Pesanan dibuat"><p className="font-display text-3xl tabular">{monthlyOrders.length}</p></Card>
        <Card title="Pembayaran terverifikasi"><p className="font-display text-2xl tabular">{rupiah(revenue)}</p><p className="text-xs text-muted-foreground">{verifiedPayments.length} transaksi pada bulan ini</p></Card>
        <Card title="Sisa tagihan pesanan"><p className="font-display text-2xl tabular">{rupiah(outstanding)}</p><p className="text-xs text-muted-foreground">Untuk pesanan yang dibuat bulan ini</p></Card>
        <Card title="Pesanan selesai"><p className="font-display text-3xl tabular">{monthlyOrders.filter((order) => order.status === "selesai").length}</p></Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Barang paling banyak disewa">
          {popularItems.length ? <ol className="divide-y">{popularItems.map(({ item, qty }) => <li key={item.id} className="flex items-center justify-between gap-4 py-3 text-sm"><span>{item.name}</span><b className="tabular">{qty} unit</b></li>)}</ol> : <p className="text-sm text-muted-foreground">Belum ada barang yang disewa bulan ini.</p>}
        </Card>
        <Card title="Pesanan bulan ini">
          {monthlyOrders.length ? <ul className="divide-y">{monthlyOrders.slice(0, 10).map((order) => <li key={order.id}><Link href={`/admin/pesanan/${order.id}`} className="flex items-center justify-between gap-3 py-3 text-sm hover:text-primary"><span><b className="block">{order.code}</b><span className="text-xs text-muted-foreground">{order.customer.name} · {tanggalPendek(order.eventStart)}</span></span><StatusBadge status={order.status} /></Link></li>)}</ul> : <p className="text-sm text-muted-foreground">Belum ada pesanan yang dibuat bulan ini.</p>}
        </Card>
      </div>
    </>
  );
}
