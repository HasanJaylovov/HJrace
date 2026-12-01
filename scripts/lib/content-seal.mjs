/**
 * The sealed container the hosted models go up to R2 in (docs/HOSTED-CONTENT.md), on the Node side: sealing for
 * scripts/site/upload-hosted.mjs and the content-seal CLI, opening for checks. The game opens them with WebCrypto
 * (src/lib/sealed-content.ts), and scripts/verify/verify-sealed-content.ts checks that both sides agree.
 *
 *   0   "LCE1"     magic
 *   4   1          format version
 *   5   key id     first byte of the SHA-256 of the 32-byte key (picks the key when a build knows several)
 *   6   IV         12 random bytes
 *   18  AES-256-GCM of the gzip-compressed file (bytes 0-17 as additional data), its 16-byte tag at the end
 *
 * The file is compressed before it is sealed: sealed bytes don't compress, so the brotli Cloudflare applies on the way
 * would gain nothing. A file without the magic is not sealed and is used as it is.
 *
 * The key is never in the repository. It comes from LIBRECORSA_CONTENT_KEY (base64; several, comma-separated, the first
 * seals and every one opens, for a key change), else from the file LIBRECORSA_CONTENT_KEY_FILE names, else from
 * `.content-key` at the repository's root (gitignored).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { constants, gunzipSync, gzipSync } from "node:zlib";

export const SEAL_MAGIC = Buffer.from("LCE1", "latin1");
export const SEAL_VERSION = 1;
/** Magic, version, key id and IV */
export const SEAL_HEADER_BYTES = 18;
export const SEAL_TAG_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The key file a maintainer may keep at the repository's root instead of the environment variable (gitignored) */
export const DEFAULT_KEY_FILE = path.join(ROOT, ".content-key");

/** Whether these bytes are a sealed container (by its magic) */
export function isSealed(bytes) {
  return bytes.length >= SEAL_HEADER_BYTES + SEAL_TAG_BYTES && SEAL_MAGIC.equals(bytes.subarray(0, 4));
}

/** The id byte a container names its key by */
export function keyId(key) {
  return createHash("sha256").update(key).digest()[0];
}

/** Keys from text: base64 (or base64url), comma- or whitespace-separated, each 32 bytes */
export function parseKeys(text) {
  const keys = String(text ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((part, i) => {
      const key = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      if (key.length !== KEY_BYTES) throw new Error(`content key ${i + 1}: ${key.length} bytes, expected ${KEY_BYTES} (base64 of 32 random bytes)`);
      return key;
    });
  return keys;
}

/**
 * The content keys this machine has: LIBRECORSA_CONTENT_KEY, else the file LIBRECORSA_CONTENT_KEY_FILE names, else
 * `.content-key` at the repository's root. `{ keys: [], from: null }` when there are none.
 */
export function loadContentKeys(env = process.env) {
  if (env.LIBRECORSA_CONTENT_KEY?.trim()) return { keys: parseKeys(env.LIBRECORSA_CONTENT_KEY), from: "LIBRECORSA_CONTENT_KEY" };
  const file = env.LIBRECORSA_CONTENT_KEY_FILE?.trim() || (existsSync(DEFAULT_KEY_FILE) ? DEFAULT_KEY_FILE : "");
  if (!file) return { keys: [], from: null };
  return { keys: parseKeys(readFileSync(file, "utf8")), from: file };
}

/** A new random key, base64 */
export function newKey() {
  return randomBytes(KEY_BYTES).toString("base64");
}

/** The file gzip-compressed as the container holds it (its size is the sealed size less header and tag) */
export function compress(plain) {
  return gzipSync(plain, { level: constants.Z_BEST_COMPRESSION, memLevel: 9 });
}

/** The size a file seals to, without a key: what --dry-run reports */
export function sealedSize(plain) {
  return SEAL_HEADER_BYTES + compress(plain).length + SEAL_TAG_BYTES;
}

/** Seals a file with `key` (compressed, then encrypted under a new random IV) */
export function seal(plain, key, { iv = randomBytes(IV_BYTES), compressed = compress(plain) } = {}) {
  if (key.length !== KEY_BYTES) throw new Error("content key must be 32 bytes");
  const header = Buffer.alloc(SEAL_HEADER_BYTES);
  SEAL_MAGIC.copy(header, 0);
  header[4] = SEAL_VERSION;
  header[5] = keyId(key);
  iv.copy(header, 6);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([header, body, cipher.getAuthTag()]);
}

/** Opens a sealed file with one of `keys`; a file that isn't sealed comes back as it is */
export function open(bytes, keys) {
  if (!isSealed(bytes)) return bytes;
  if (bytes[4] !== SEAL_VERSION) throw new Error(`sealed file of format ${bytes[4]}: this tool reads format ${SEAL_VERSION}`);
  const header = bytes.subarray(0, SEAL_HEADER_BYTES);
  const tag = bytes.subarray(bytes.length - SEAL_TAG_BYTES);
  const body = bytes.subarray(SEAL_HEADER_BYTES, bytes.length - SEAL_TAG_BYTES);
  const candidates = keys.filter((k) => keyId(k) === bytes[5]);
  if (!candidates.length) throw new Error("sealed with a key this machine doesn't have");
  for (const key of candidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(6, SEAL_HEADER_BYTES));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      const compressed = Buffer.concat([decipher.update(body), decipher.final()]);
      return gunzipSync(compressed);
    } catch {
      // A key with the same id byte, or a damaged file: the next candidate
    }
  }
  throw new Error("the sealed file is damaged, or sealed with another key");
}
