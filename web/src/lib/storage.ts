import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { get, put } from "@vercel/blob";

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};
const PRIVATE_PAYMENT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "application/pdf": "pdf",
};

type BlobAccess = "public" | "private";

async function hasValidFileSignature(file: File) {
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (file.type === "image/jpeg") return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  if (file.type === "image/png") return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => header[index] === byte);
  if (file.type === "application/pdf") return new TextDecoder().decode(header.slice(0, 5)) === "%PDF-";
  return false;
}

function blobEnabled() {
  return process.env.VERCEL === "1"
    || Boolean(process.env.BLOB_PUBLIC_STORE_ID || process.env.BLOB_PRIVATE_STORE_ID)
    || Boolean(process.env.BLOB_PUBLIC_READ_WRITE_TOKEN || process.env.BLOB_PRIVATE_READ_WRITE_TOKEN);
}

function blobCredentials(access: BlobAccess) {
  const prefix = access === "public" ? "BLOB_PUBLIC" : "BLOB_PRIVATE";
  const storeId = process.env[`${prefix}_STORE_ID`];
  const token = process.env[`${prefix}_READ_WRITE_TOKEN`];
  if (process.env.VERCEL === "1" && !storeId) {
    throw new Error(`${prefix}_STORE_ID belum dikonfigurasi untuk Vercel Blob.`);
  }
  if (!process.env.VERCEL_OIDC_TOKEN && !token) {
    throw new Error(`Token akses ${access} Blob belum dikonfigurasi.`);
  }
  return { ...(storeId ? { storeId } : {}), ...(token ? { token } : {}) };
}

async function readPrivateBlob(key: string) {
  const result = await get(key, { ...blobCredentials("private"), access: "private", useCache: false });
  if (!result || result.statusCode !== 200) throw new Error("File privat tidak ditemukan.");
  return Buffer.from(await new Response(result.stream).arrayBuffer());
}

function safePrivateKey(key: string, folder: "payment-proofs" | "identity-documents") {
  return new RegExp(`^(?:${folder}/)?[a-f0-9-]{36}\.(?:jpg|png|pdf)$`).test(key);
}

export async function saveItemImage(file: File) {
  const extension = IMAGE_EXTENSIONS[file.type];
  if (!extension) throw new Error("Foto barang harus berformat JPG atau PNG.");
  if (!file.size || file.size > 3 * 1024 * 1024) throw new Error("Ukuran foto barang maksimal 3 MB.");
  if (!await hasValidFileSignature(file)) throw new Error("Isi foto barang tidak sesuai dengan format JPG atau PNG.");

  const filename = `${randomUUID()}.${extension}`;
  if (blobEnabled()) {
    const blob = await put(`items/${filename}`, file, { ...blobCredentials("public"), access: "public", addRandomSuffix: false, contentType: file.type });
    return blob.url;
  }
  const folder = path.join(process.cwd(), "public", "uploads", "items");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, filename), Buffer.from(await file.arrayBuffer()), { flag: "wx" });
  return `/uploads/items/${filename}`;
}

export async function savePaymentProof(file: File) {
  const extension = PRIVATE_PAYMENT_TYPES[file.type];
  if (!extension) throw new Error("Bukti pembayaran harus JPG, PNG, atau PDF.");
  if (!file.size || file.size > 2 * 1024 * 1024) throw new Error("Ukuran bukti pembayaran maksimal 2 MB.");
  if (!await hasValidFileSignature(file)) throw new Error("Isi bukti pembayaran tidak sesuai dengan format JPG, PNG, atau PDF.");
  const filename = `${randomUUID()}.${extension}`;
  if (blobEnabled()) {
    const blob = await put(`payment-proofs/${filename}`, file, { ...blobCredentials("private"), access: "private", addRandomSuffix: false, contentType: file.type });
    return blob.pathname;
  }
  const folder = path.join(process.cwd(), "private-storage", "payment-proofs");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, filename), Buffer.from(await file.arrayBuffer()), { flag: "wx" });
  return filename;
}

export async function saveIdentityDocument(file: File) {
  const extension = PRIVATE_PAYMENT_TYPES[file.type];
  if (!extension) throw new Error("Foto KTP harus JPG, PNG, atau PDF.");
  if (!file.size || file.size > 2 * 1024 * 1024) throw new Error("Ukuran foto KTP maksimal 2 MB.");
  if (!await hasValidFileSignature(file)) throw new Error("Isi foto KTP tidak sesuai dengan format JPG, PNG, atau PDF.");
  const filename = `${randomUUID()}.${extension}`;
  if (blobEnabled()) {
    const blob = await put(`identity-documents/${filename}`, file, { ...blobCredentials("private"), access: "private", addRandomSuffix: false, contentType: file.type });
    return blob.pathname;
  }
  const folder = path.join(process.cwd(), "private-storage", "identity-documents");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, filename), Buffer.from(await file.arrayBuffer()), { flag: "wx" });
  return filename;
}

export async function readIdentityDocument(key: string) {
  if (!safePrivateKey(key, "identity-documents")) throw new Error("File KTP tidak valid.");
  if (blobEnabled()) return readPrivateBlob(key.startsWith("identity-documents/") ? key : `identity-documents/${key}`);
  return readFile(path.join(process.cwd(), "private-storage", "identity-documents", path.basename(key)));
}

export async function readPaymentProof(key: string) {
  if (!safePrivateKey(key, "payment-proofs")) throw new Error("File bukti pembayaran tidak valid.");
  if (blobEnabled()) return readPrivateBlob(key.startsWith("payment-proofs/") ? key : `payment-proofs/${key}`);
  return readFile(path.join(process.cwd(), "private-storage", "payment-proofs", path.basename(key)));
}
