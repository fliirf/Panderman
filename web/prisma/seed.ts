
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "../src/generated/prisma/client";
import { items, packages, settings } from "../src/lib/data/mock";

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
});

const prisma = new PrismaClient({ adapter });

async function main() {
  console.log("Memulai proses memasukkan data...");

  // 1. Memasukkan data barang
  for (const item of items) {
    await prisma.item.upsert({
      where: { slug: item.slug },
      update: {
        name: item.name,
        category: item.category,
        description: item.description,
        spec: item.spec,
        price: item.price,
        unit: item.unit,
        stock: item.stock,
        replacementPrice: item.replacementPrice,
        image: item.image,
      },
      create: {
        id: item.id,
        slug: item.slug,
        name: item.name,
        category: item.category,
        description: item.description,
        spec: item.spec,
        price: item.price,
        unit: item.unit,
        stock: item.stock,
        replacementPrice: item.replacementPrice,
        image: item.image,
      },
    });
  }

  console.log(`${items.length} barang berhasil diproses.`);

  // 2. Memasukkan data paket dan isi paket
  for (const pkg of packages) {
    const contents = pkg.contents.map((content) => ({
      qty: content.qty,
      item: {
        connect: { id: content.itemId },
      },
    }));

    await prisma.package.upsert({
      where: { slug: pkg.slug },
      update: {
        name: pkg.name,
        description: pkg.description,
        guestCapacity: pkg.guestCapacity,
        price: pkg.price,
        image: pkg.image,
        contents: {
          deleteMany: {},
          create: contents,
        },
      },
      create: {
        id: pkg.id,
        slug: pkg.slug,
        name: pkg.name,
        description: pkg.description,
        guestCapacity: pkg.guestCapacity,
        price: pkg.price,
        image: pkg.image,
        contents: {
          create: contents,
        },
      },
    });
  }

  console.log(`${packages.length} paket berhasil diproses.`);

  // 3. Memasukkan zona pengiriman yang dipakai saat checkout
  for (const zone of settings.zones) {
    await prisma.deliveryZone.upsert({
      where: { id: zone.id },
      update: { name: zone.name, maxKm: zone.maxKm, fee: zone.fee },
      create: zone,
    });
  }

  console.log(`${settings.zones.length} zona pengiriman berhasil diproses.`);

  // 4. Memasukkan pengaturan toko dan rekening contoh jika belum ada
  await prisma.settings.upsert({
    where: { id: "main" },
    update: {},
    create: {
      id: "main",
      dpPercent: settings.dpPercent,
      dpDeadlineHours: settings.dpDeadlineHours,
      extraDayRate: settings.extraDayRate,
      minDaysBefore: settings.installWindow.minDaysBefore,
      maxDaysBefore: settings.installWindow.maxDaysBefore,
      pickupAddress: settings.pickupAddress,
    },
  });

  for (const account of settings.bankAccounts) {
    const existing = await prisma.bankAccount.findFirst({
      where: { bank: account.bank, number: account.number },
      select: { id: true },
    });
    if (existing) {
      await prisma.bankAccount.update({ where: { id: existing.id }, data: { holder: account.holder, isActive: true } });
    } else {
      await prisma.bankAccount.create({ data: account });
    }
  }

  console.log(`${settings.bankAccounts.length} rekening contoh berhasil diproses.`);

  // 5. Akun admin dari .env (ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME opsional). Dilewati bila belum diisi.
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 8) throw new Error("ADMIN_PASSWORD minimal 8 karakter.");
    const existing = await prisma.user.findUnique({ where: { email: adminEmail }, select: { id: true } });
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { role: "admin", twoFactorEnabled: true, emailVerified: true } });
      console.log(`Akun ${adminEmail} sudah ada, dijadikan admin.`);
    } else {
      const user = await prisma.user.create({
        data: { email: adminEmail, name: process.env.ADMIN_NAME || "Admin Panderman", emailVerified: true, role: "admin", twoFactorEnabled: true },
      });
      await prisma.account.create({ data: { userId: user.id, accountId: user.id, providerId: "credential", password: await hashPassword(adminPassword) } });
      console.log(`Akun admin ${adminEmail} dibuat.`);
    }
  } else {
    console.log("ADMIN_EMAIL/ADMIN_PASSWORD belum diisi di .env, akun admin dilewati.");
  }

  // 6. Memeriksa jumlah data
  const totalItems = await prisma.item.count();
  const totalPackages = await prisma.package.count();
  const totalPackageItems = await prisma.packageItem.count();

  console.log("\nHasil pemasukan data:");
  console.log("Total barang:", totalItems);
  console.log("Total paket:", totalPackages);
  console.log("Total isi paket:", totalPackageItems);
}

main()
  .catch((error) => {
    console.error("Terjadi kesalahan:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
