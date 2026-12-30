# Vendored ML-DSA verification

`noble-mldsa.js` is the self-contained ESM bundle of `@noble/post-quantum`
version 0.8.1. It is built from:

```text
export { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
npx esbuild entry.js --bundle --format=esm --minify --legal-comments=inline --outfile=noble-mldsa.js
```

The bundle retains the upstream MIT license notice. Verification uses
`ml_dsa44.verify(signature, message, publicKey)`, with binary inputs as
`Uint8Array`s. This same-origin vendor file is used by both the Monitor and
Issuer Console.
