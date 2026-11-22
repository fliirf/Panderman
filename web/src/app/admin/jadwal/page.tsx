import { MonthSchedule } from "@/components/month-schedule";
import { PageHeader } from "@/components/shared";
import { getOrders } from "@/lib/data";
import { scheduleEvents } from "@/lib/schedule";
import { Suspense } from "react";

export const metadata = { title: "Jadwal" };

export default function JadwalPage() {
  return (
    <>
      <PageHeader title="Jadwal lapangan" description="Pemasangan, pembongkaran, pengambilan, dan pengembalian dalam satu kalender." />
      <Suspense fallback={<div className="min-h-96 animate-pulse rounded-2xl bg-muted/30" />}>
        <JadwalData />
      </Suspense>
    </>
  );
}

async function JadwalData() {
  const orders = await getOrders();
  return <MonthSchedule events={scheduleEvents(orders)} />;
}
