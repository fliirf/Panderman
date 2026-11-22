
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user.role !== "admin") {
    return NextResponse.json({ success: false, message: "Tidak diizinkan." }, { status: 403 });
  }

  try {
    const totalItems = await prisma.item.count();

    return NextResponse.json({
      success: true,
      message: "Koneksi database berhasil!",
      totalItems,
    });
  } catch (error) {
    console.error("Database error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Gagal mengambil data dari database.",
      },
      { status: 500 }
    );
  }
}
