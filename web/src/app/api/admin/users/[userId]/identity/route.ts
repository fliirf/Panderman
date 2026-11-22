import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readIdentityDocument } from "@/lib/storage";

export async function GET(_request: Request, { params }: RouteContext<"/api/admin/users/[userId]/identity">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user.role !== "admin") return new NextResponse("Tidak diizinkan.", { status: 403 });

  const { userId } = await params;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { identityDocumentKey: true } });
  if (!user?.identityDocumentKey) return new NextResponse("Foto KTP tidak ditemukan.", { status: 404 });

  try {
    const file = await readIdentityDocument(user.identityDocumentKey);
    const type = user.identityDocumentKey.endsWith(".pdf") ? "application/pdf" : user.identityDocumentKey.endsWith(".png") ? "image/png" : "image/jpeg";
    return new NextResponse(file, {
      headers: {
        "Content-Type": type,
        "Content-Disposition": `inline; filename="${user.identityDocumentKey.split("/").at(-1)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new NextResponse("Foto KTP tidak tersedia.", { status: 404 });
  }
}
