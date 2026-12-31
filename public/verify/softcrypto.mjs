// Pure-JavaScript SHA-256 and ES256 (ECDSA P-256) verification.
// Fallback for browsers without WebCrypto, which browsers expose only in
// secure contexts (HTTPS or localhost). On plain HTTP — for example a LAN or
// Tailscale address — crypto.subtle is undefined, so the verifier uses this
// module instead. It only checks public signatures and touches no secrets.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const rotr = (x, n) => (x >>> n) | (x << (32 - n))

export function sha256(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input)
  const len = data.length
  const buf = new Uint8Array(((len + 72) >> 6) << 6)
  buf.set(data)
  buf[len] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(buf.length - 8, Math.floor(len / 0x20000000), false)
  view.setUint32(buf.length - 4, (len << 3) >>> 0, false)
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const W = new Uint32Array(64)
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15],
        b = W[i - 2]
      W[i] =
        (W[i - 16] +
          (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) +
          W[i - 7] +
          (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>>
        0
    }
    let a = H[0],
      b = H[1],
      c = H[2],
      d = H[3],
      e = H[4],
      f = H[5],
      g = H[6],
      h = H[7]
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false)
  return out
}

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const A = P - 3n
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n
const G = [GX, GY, 1n]

const mod = (x, m = P) => ((x % m) + m) % m
function invert(x, m) {
  let a = mod(x, m),
    b = m,
    u = 1n,
    v = 0n
  while (b) {
    const q = a / b
    ;[a, b] = [b, a - q * b]
    ;[u, v] = [v, u - q * v]
  }
  if (a !== 1n) throw Error('not invertible')
  return mod(u, m)
}
// Jacobian coordinates [X, Y, Z] represent (X/Z^2, Y/Z^3); null is infinity.
function double(point) {
  if (!point) return null
  const [X, Y, Z] = point
  if (!Y) return null
  const y2 = mod(Y * Y),
    z2 = mod(Z * Z)
  const S = mod(4n * X * y2)
  const M = mod(3n * X * X + A * mod(z2 * z2))
  const X3 = mod(M * M - 2n * S)
  return [X3, mod(M * (S - X3) - 8n * mod(y2 * y2)), mod(2n * Y * Z)]
}
function add(p, q) {
  if (!p) return q
  if (!q) return p
  const [X1, Y1, Z1] = p,
    [X2, Y2, Z2] = q
  const z1z1 = mod(Z1 * Z1),
    z2z2 = mod(Z2 * Z2)
  const u1 = mod(X1 * z2z2),
    u2 = mod(X2 * z1z1)
  const s1 = mod(Y1 * Z2 * z2z2),
    s2 = mod(Y2 * Z1 * z1z1)
  const h = mod(u2 - u1),
    r = mod(s2 - s1)
  if (!h) return !r ? double(p) : null
  const hh = mod(h * h),
    hhh = mod(h * hh),
    v = mod(u1 * hh)
  const X3 = mod(r * r - hhh - 2n * v)
  return [X3, mod(r * (v - X3) - s1 * hhh), mod(h * Z1 * Z2)]
}
function multiply(point, k) {
  let acc = null,
    base = point
  while (k > 0n) {
    if (k & 1n) acc = add(acc, base)
    base = double(base)
    k >>= 1n
  }
  return acc
}
function decodeBase64Url(value) {
  const s = String(value)
    .replace(/-/g, '+')
    .replace(/_/g, '/')
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
const toBig = (bytes) => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n)

// Verifies a raw IEEE P1363 ES256 signature (r || s, 64 bytes) the same way
// WebCrypto's ECDSA/P-256 verify does. Returns false on any malformed input.
export function verifyP256(jwk, signature, message) {
  try {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false
    if (!(signature instanceof Uint8Array) || signature.length !== 64) return false
    const qx = toBig(decodeBase64Url(jwk.x)),
      qy = toBig(decodeBase64Url(jwk.y))
    if (qx >= P || qy >= P) return false
    if (mod(qy * qy) !== mod(qx * qx * qx + A * qx + B)) return false
    const r = toBig(signature.subarray(0, 32)),
      s = toBig(signature.subarray(32))
    if (r < 1n || r >= N || s < 1n || s >= N) return false
    const z = toBig(sha256(message)),
      w = invert(s, N)
    const point = add(multiply(G, mod(z * w, N)), multiply([qx, qy, 1n], mod(r * w, N)))
    if (!point) return false
    const zi = invert(point[2], P)
    return mod(mod(point[0] * zi * zi) % N, N) === r
  } catch {
    return false
  }
}
