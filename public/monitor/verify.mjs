import { ml_dsa44 } from "./vendor/noble-mldsa.js";

const encoder = new TextEncoder();

export function fromHex(value) {
  if (!/^(?:[0-9a-f]{2})+$/.test(value)) throw new Error("Invalid hex hash");
  return Uint8Array.from(value.match(/.{2}/g), (part) => Number.parseInt(part, 16));
}

export function toHex(bytes) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export function fromBase64(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Browsers only expose crypto.subtle in secure contexts, so pages opened over
// plain HTTP (LAN or Tailscale addresses) use this small pure-JS SHA-256.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
function softSha256(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const len = data.length;
  const buf = new Uint8Array(((len + 72) >> 6) << 6);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, Math.floor(len / 0x20000000), false);
  view.setUint32(buf.length - 4, (len << 3) >>> 0, false);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15], b = W[i - 2];
      W[i] =
        (W[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + W[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

export async function sha256(bytes) {
  const subtle = globalThis.crypto?.subtle;
  return subtle ? new Uint8Array(await subtle.digest("SHA-256", bytes)) : softSha256(bytes);
}

export async function nodeHash(left, right) {
  const pair = new Uint8Array(65);
  pair[0] = 1;
  pair.set(left, 1);
  pair.set(right, 33);
  return sha256(pair);
}

export async function verifyInclusion(leaf, index, treeSize, path, root) {
  if (!Number.isInteger(index) || index < 0 || treeSize <= 0 || index >= treeSize) return false;
  if (leaf.length !== 32 || root.length !== 32 || path.some((item) => item.length !== 32)) return false;
  let fn = index;
  let sn = treeSize - 1;
  let result = leaf;
  for (const sibling of path) {
    if (fn === sn || (fn & 1) === 1) {
      result = await nodeHash(sibling, result);
      while (fn !== 0 && (fn & 1) === 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      result = await nodeHash(result, sibling);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && toHex(result) === toHex(root);
}

export async function verifyConsistency(first, second, proof, root1, root2) {
  if (first <= 0 || first > second || root1.length !== 32 || root2.length !== 32) return false;
  if (first === second) return proof.length === 0 && toHex(root1) === toHex(root2);
  if (!proof.length || proof.some((item) => item.length !== 32)) return false;
  let fn = first - 1;
  let sn = second - 1;
  while ((fn & 1) === 1) {
    fn >>= 1;
    sn >>= 1;
  }
  let firstResult;
  let secondResult;
  let path;
  if (fn === 0) {
    firstResult = root1;
    secondResult = root1;
    path = proof;
  } else {
    firstResult = proof[0];
    secondResult = proof[0];
    path = proof.slice(1);
  }
  for (const sibling of path) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      firstResult = await nodeHash(sibling, firstResult);
      secondResult = await nodeHash(sibling, secondResult);
      while (fn !== 0 && (fn & 1) === 0) {
        fn >>= 1;
        sn >>= 1;
      }
    } else {
      secondResult = await nodeHash(secondResult, sibling);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return toHex(firstResult) === toHex(root1) && toHex(secondResult) === toHex(root2);
}

export async function verifyCheckpoint(checkpoint, keys, origin) {
  const expectedBody = `${origin}\n${checkpoint.tree_size}\n${toBase64(fromHex(checkpoint.root_hash))}\n`;
  const bodyValid = checkpoint.note_body === expectedBody;
  const logKey = keys.log_keys.find((item) => item.key_id === checkpoint.log_key_id);
  let logValid = false;
  if (bodyValid && logKey) {
    try {
      logValid = mlDsaVerify(checkpoint.log_sig, checkpoint.note_body, logKey.public_key);
    } catch {
      logValid = false;
    }
  }
  const witnesses = await Promise.all(keys.witness_keys.map(async (key) => {
    const signature = checkpoint.witnesses.find((item) => item.witness_id === key.witness_id);
    let valid = false;
    if (signature && bodyValid) {
      try {
        valid = mlDsaVerify(signature.sig, checkpoint.note_body, key.public_key);
      } catch {
        valid = false;
      }
    }
    return { witness_id: key.witness_id, key_id: key.key_id, present: Boolean(signature), valid, signed_at: signature?.signed_at };
  }));
  return { bodyValid, logValid, witnesses };
}

function mlDsaVerify(signature, message, publicKey) {
  return ml_dsa44.verify(
    fromBase64(signature),
    encoder.encode(message),
    fromBase64(publicKey),
  );
}
