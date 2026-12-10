import { NextResponse } from "next/server";
import { buildNotaPdf } from "@/lib/nota";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const nota = await buildNotaPdf((await params).id);
  if (!nota) return NextResponse.json({ error: "Nota tidak ditemukan." }, { status: 404 });

  return new NextResponse(nota.pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="nota-${nota.order.code}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
