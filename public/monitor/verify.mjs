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

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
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
