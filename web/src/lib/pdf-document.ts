const WIN_ANSI_REPLACEMENTS: Record<string, string> = {
  "–": "-",
  "—": "-",
  "’": "'",
  "‘": "'",
  "“": '"',
  "”": '"',
  "…": "...",
  "•": "*",
};

function pdfHexText(value: string) {
  const bytes: string[] = [];
  for (const char of value) {
    const normalized = WIN_ANSI_REPLACEMENTS[char] ?? char;
    for (const outputChar of normalized) {
      const code = outputChar.codePointAt(0) ?? 63;
      bytes.push((code <= 255 ? code : 63).toString(16).padStart(2, "0"));
    }
  }
  return `<${bytes.join("")}>`;
}

function wrapLine(value: string, width: number) {
  const words = value.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** Create a small, dependency-free PDF containing selectable text. */
export function createTextPdf(sourceLines: string[]) {
  const wrapped = sourceLines.flatMap((line) => wrapLine(line, 92));
  const perPage = 46;
  const pages = Array.from({ length: Math.max(1, Math.ceil(wrapped.length / perPage)) }, (_, index) =>
    wrapped.slice(index * perPage, (index + 1) * perPage),
  );

  const objects: string[] = [];
  const setObject = (id: number, body: string) => { objects[id] = `${id} 0 obj\n${body}\nendobj\n`; };
  const pageIds = pages.map((_, index) => 4 + index * 2);
  setObject(1, "<< /Type /Catalog /Pages 2 0 R >>");
  setObject(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  setObject(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");

  pages.forEach((lines, pageIndex) => {
    const pageId = pageIds[pageIndex];
    const contentId = pageId + 1;
    const commands = lines.map((line, lineIndex) => {
      const fontSize = pageIndex === 0 && lineIndex === 0 ? 18 : 10;
      const y = 790 - lineIndex * 15;
      return `BT /F1 ${fontSize} Tf 1 0 0 1 48 ${y} Tm ${pdfHexText(line)} Tj ET`;
    });
    commands.push(`BT /F1 8 Tf 1 0 0 1 48 34 Tm ${pdfHexText(`Halaman ${pageIndex + 1} dari ${pages.length}`)} Tj ET`);
    const stream = commands.join("\n");
    setObject(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    setObject(contentId, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  let document = "%PDF-1.4\n";
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = document.length;
    document += objects[id];
  }
  const xrefOffset = document.length;
  document += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) document += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new TextEncoder().encode(document);
}
