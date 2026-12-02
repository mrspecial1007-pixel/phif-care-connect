import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { SHA256 } from "@noble/hashes/sha2";
import { deflateRawSync, inflateRawSync } from "node:zlib";

// Pinned SHA implementation: preserve the existing streaming fingerprint across requests.
export class AuditDigest extends SHA256 {
  save() {
    return { words: this.get(), bytes: [...this.buffer], length: this.length, pos: this.pos };
  }
  restore(s: ReturnType<AuditDigest["save"]>) {
    this.set(...s.words);
    this.buffer.set(s.bytes);
    this.length = s.length;
    this.pos = s.pos;
    return this;
  }
  hex() {
    return Buffer.from(this.digest()).toString("hex");
  }
}

export const AUDIT_CHECKPOINT_MAX_BYTES = 8 * 1024 * 1024;
export const AUDIT_TOKEN_MAX_LENGTH = Math.ceil(((AUDIT_CHECKPOINT_MAX_BYTES + 28) * 4) / 3);
const key = () => {
  if (!process.env.SESSION_SECRET) throw new Error("تعذر تأمين نقطة الاستئناف");
  return createHash("sha256")
    .update("phif-audit-checkpoint-v1\0")
    .update(process.env.SESSION_SECRET)
    .digest();
};
const aad = (pharmacyId: string, userId: string) =>
  Buffer.from(JSON.stringify(["audit-v1", pharmacyId, userId]));

/** Authenticated encryption, never plaintext client state or a worker-local session. */
export function sealAuditCheckpoint(state: unknown, pharmacyId: string, userId: string) {
  const bytes = Buffer.from(JSON.stringify(state));
  if (bytes.length > AUDIT_CHECKPOINT_MAX_BYTES)
    throw new Error("تجاوزت نقطة الاستئناف حد النقل الآمن؛ لم يكتمل الفحص");
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(aad(pharmacyId, userId));
  // Compress before encryption; HTTP compression cannot reduce encrypted checkpoint payloads.
  const compressed = deflateRawSync(bytes, { level: 1 });
  if (compressed.length > AUDIT_CHECKPOINT_MAX_BYTES)
    throw new Error("تجاوزت نقطة الاستئناف حد النقل الآمن؛ لم يكتمل الفحص");
  return Buffer.concat([
    iv,
    cipher.update(compressed),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

export function openAuditCheckpoint<T extends { version: number; expiresAt: number }>(
  token: string,
  pharmacyId: string,
  userId: string,
): T {
  try {
    if (!token || token.length > AUDIT_TOKEN_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token))
      throw new Error();
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length < 28 || bytes.length > AUDIT_CHECKPOINT_MAX_BYTES + 28) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12));
    decipher.setAAD(aad(pharmacyId, userId));
    decipher.setAuthTag(bytes.subarray(-16));
    const compressed = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    const plaintext = inflateRawSync(compressed, { maxOutputLength: AUDIT_CHECKPOINT_MAX_BYTES });
    const state = JSON.parse(plaintext.toString()) as T;
    if (state.version !== 1 || !Number.isFinite(state.expiresAt) || state.expiresAt <= Date.now())
      throw new Error();
    return state;
  } catch {
    throw new Error("نقطة الاستئناف منتهية أو غير صالحة لهذه الجلسة؛ ابدأ فحصًا جديدًا");
  }
}
