import "server-only";
import { connection } from "next/server";
import { headers } from "next/headers";
import { availableQty, type BookingOrder } from "../booking.ts";
import { addDays, toISO } from "../dates.ts";
import type { Category, ISODate, Order } from "../types";
import { settings } from "./mock";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import type { Prisma } from "@/generated/prisma/client";

// Satu-satunya pintu data database untuk UI.

export async function getItems(
  filter: { category?: Category; q?: string; maxPrice?: number } = {}
) {
  await connection();

  return prisma.item.findMany({
    where: {
      ...(filter.category && {
        category: filter.category,
      }),
      ...(filter.q && {
        name: {
          contains: filter.q,
          mode: "insensitive",
        },
      }),
      ...(filter.maxPrice !== undefined && {
        price: {
          lte: filter.maxPrice,
        },
      }),
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}


export async function getAllItems() {
  await connection();

  return prisma.item.findMany({
    orderBy: {
      createdAt: "desc",
    },
  });
}


export async function getItem(slug: string) {
  await connection();

  return prisma.item.findUnique({
    where: { slug },
  });
}

export async function getPackages(
  filter: { minGuests?: number } = {}
) {
  await connection();

  return prisma.package.findMany({
    where: {
      ...(filter.minGuests !== undefined && {
        guestCapacity: {
          gte: filter.minGuests,
        },
      }),
    },
    include: {
      contents: {
        select: {
          itemId: true,
          qty: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}

export async function getPackage(slug: string) {
  await connection();

  return prisma.package.findUnique({
    where: { slug },
    include: {
      contents: {
        select: {
          itemId: true,
          qty: true,
        },
      },
    },
  });
}

export async function getSettings() {
  await connection();
  const [store, zones, bankAccounts] = await Promise.all([
    prisma.settings.findUnique({ where: { id: "main" } }),
    prisma.deliveryZone.findMany({ orderBy: { maxKm: "asc" } }),
    prisma.bankAccount.findMany({ where: { isActive: true }, orderBy: { createdAt: "asc" } }),
  ]);

  return {
    ...settings,
    dpPercent: store?.dpPercent ?? settings.dpPercent,
    dpDeadlineHours: store?.dpDeadlineHours ?? settings.dpDeadlineHours,
    extraDayRate: store?.extraDayRate ?? settings.extraDayRate,
    installWindow: {
      minDaysBefore: store?.minDaysBefore ?? settings.installWindow.minDaysBefore,
      maxDaysBefore: store?.maxDaysBefore ?? settings.installWindow.maxDaysBefore,
    },
    pickupAddress: store?.pickupAddress || settings.pickupAddress,
    zones: zones.length ? zones : settings.zones,
    bankAccounts: bankAccounts.length ? bankAccounts.map(({ bank, number, holder }) => ({ bank, number, holder })) : settings.bankAccounts,
  };
}

const ACTIVE_STATUSES = [
  "menunggu_jadwal",
  "menunggu_pembayaran",
  "menunggu_verifikasi",
  "dp_terverifikasi",
  "lunas",
] as const;

async function getBookingSnapshot() {
  const [dbOrders, dbPackages, dbItems] = await Promise.all([
    prisma.order.findMany({
      where: { status: { in: [...ACTIVE_STATUSES] } },
      select: {
        status: true,
        eventStart: true,
        installDate: true,
        teardownDate: true,
        prasmananMode: true,
        prasmananPickupDate: true,
        prasmananReturnDate: true,
        lines: { select: { kind: true, itemId: true, packageId: true, qty: true, price: true } },
      },
    }),
    prisma.package.findMany({
      include: { contents: { select: { itemId: true, qty: true } } },
    }),
    prisma.item.findMany(),
  ]);

  const packageData = dbPackages.map((pkg) => ({
    ...pkg,
    contents: pkg.contents,
  }));

  const bookingOrders: BookingOrder[] = dbOrders.map((order) => ({
    status: order.status,
    eventStart: toISO(order.eventStart),
    ...(order.installDate ? { installDate: toISO(order.installDate) } : {}),
    teardownDate: toISO(order.teardownDate),
    prasmanan: order.prasmananMode
      ? {
          mode: order.prasmananMode,
          pickupDate: order.prasmananPickupDate ? toISO(order.prasmananPickupDate) : undefined,
          returnDate: order.prasmananReturnDate ? toISO(order.prasmananReturnDate) : undefined,
        }
      : undefined,
    lines: toAppOrderLines(order.lines),
  }));

  return { bookingOrders, packages: packageData, items: dbItems };
}

/** Sisa stok per barang untuk rentang tanggal tertentu. */
export async function getAvailability(from: ISODate, to: ISODate = from) {
  await connection();
  const { bookingOrders, packages, items } = await getBookingSnapshot();
  return Object.fromEntries(items.map((i) => [i.id, availableQty(i, from, to, bookingOrders, packages)]));
}

/**
 * Sisa stok untuk tanggal acara: rentang diperlebar H-1 (pasang) s.d. H+1 (bongkar).
 * ponytail: perkiraan untuk katalog; checkout memakai tanggal pasang sebenarnya.
 */
export async function getEventAvailability(mulai?: ISODate, selesai?: ISODate) {
  if (!mulai) return undefined;
  const stock = await getAvailability(addDays(mulai, -1), addDays(selesai ?? mulai, 1));
  const packages = await prisma.package.findMany({
    include: { contents: { select: { itemId: true, qty: true } } },
  });
  const pkg = Object.fromEntries(
    packages.map((p) => [p.id, p.contents.length
      ? Math.min(...p.contents.map((c) => Math.floor((stock[c.itemId] ?? 0) / c.qty)))
      : 0]),
  );
  return { items: stock, packages: pkg };
}

export async function getLockedInstallDates() {
  await connection();
  const dates = await prisma.order.findMany({
    where: { status: { in: [...ACTIVE_STATUSES] }, installDate: { not: null } },
    select: { installDate: true },
  });
  return dates.flatMap((order) => order.installDate ? [toISO(order.installDate)] : []);
}

const ORDER_INCLUDE = {
  lines: true,
  user: { select: { identityDocumentKey: true } },
  payments: { orderBy: { createdAt: "asc" } },
  proposals: { orderBy: { createdAt: "desc" } },
  returnRecord: true,
} satisfies Prisma.OrderInclude;

type DbOrder = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type StoredOrderLine = {
  kind: "item" | "package";
  itemId: string | null;
  packageId: string | null;
  qty: number;
  price: number;
};

function toAppOrderLines(lines: StoredOrderLine[]): Order["lines"] {
  const mapped: Order["lines"] = [];
  for (const line of lines) {
    if (line.kind === "item" && line.itemId) {
      mapped.push({ kind: "item", itemId: line.itemId, qty: line.qty, price: line.price });
    } else if (line.kind === "package" && line.packageId) {
      mapped.push({ kind: "package", packageId: line.packageId, qty: line.qty, price: line.price });
    }
  }
  return mapped;
}

function toAppOrder(row: DbOrder, includePrivateProofs = false): Order {
  const proposal = row.proposals[0];
  return {
    id: row.id,
    code: row.code,
    userId: row.userId,
    customer: {
      name: row.customerName,
      phone: row.customerPhone,
      ...(row.customerEmail ? { email: row.customerEmail } : {}),
      ...(includePrivateProofs && row.user.identityDocumentKey ? { identityDocumentUrl: `/api/admin/users/${row.userId}/identity` } : {}),
    },
    status: row.status,
    lines: toAppOrderLines(row.lines),
    eventStart: toISO(row.eventStart),
    eventEnd: toISO(row.eventEnd),
    ...(row.installDate ? { installDate: toISO(row.installDate) } : {}),
    teardownDate: toISO(row.teardownDate),
    ...(row.prasmananMode ? {
      prasmanan: {
        mode: row.prasmananMode,
        ...(row.prasmananPickupDate ? { pickupDate: toISO(row.prasmananPickupDate) } : {}),
        ...(row.prasmananReturnDate ? { returnDate: toISO(row.prasmananReturnDate) } : {}),
      },
    } : {}),
    ...(row.addressText ? {
      address: {
        text: row.addressText,
        note: row.addressNote ?? "",
        zoneId: row.deliveryZoneId ?? "",
      },
    } : {}),
    extraDays: row.extraDays,
    deliveryFeeAtOrder: row.deliveryFeeAtOrder,
    extraDayRateAtOrder: row.extraDayRateAtOrder,
    dpPercentAtOrder: row.dpPercentAtOrder,
    ...(proposal ? {
      proposal: {
        installDate: toISO(proposal.installDate),
        extraDays: proposal.extraDays,
        note: proposal.note,
        status: proposal.status,
      },
    } : {}),
    scheme: row.scheme,
    method: row.method,
    payments: row.payments.map((payment) => ({
      id: payment.id,
      type: payment.type,
      method: payment.method,
      amount: payment.amount,
      status: payment.status,
      createdAt: payment.createdAt.toISOString(),
      ...(includePrivateProofs && payment.proofUrl ? { proofUrl: `/api/admin/payments/${payment.id}/proof` } : {}),
    })),
    ...(row.returnRecord ? {
      penalty: {
        amount: row.returnRecord.totalPenalty,
        note: row.returnRecord.note ?? "Denda pengembalian",
      },
    } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getMyOrders() {
  await connection();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return [];

  const rows = await prisma.order.findMany({
    where: { userId: session.user.id },
    include: ORDER_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => toAppOrder(row));
}

export async function getHasIdentityDocument() {
  await connection();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return false;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { identityDocumentKey: true } });
  return Boolean(user?.identityDocumentKey);
}

export async function getOrders() {
  await connection();
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user.role !== "admin") return [];

  const rows = await prisma.order.findMany({
    include: ORDER_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => toAppOrder(row, true));
}

export async function getOrder(id: string) {
  await connection();
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return undefined;

  const isAdmin = session.user.role === "admin";
  const row = await prisma.order.findFirst({
    where: { id, ...(!isAdmin ? { userId: session.user.id } : {}) },
    include: ORDER_INCLUDE,
  });
  if (row) return toAppOrder(row, isAdmin);
  return undefined;
}
