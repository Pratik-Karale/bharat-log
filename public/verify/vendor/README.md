jsQR 1.4.0 (MIT), npm jsqr/dist/jsQR.js and LICENSE.
@noble/post-quantum 0.8.1 (MIT), npm, bundled with @noble/hashes and @noble/curves. Entry exports ml_dsa44 from @noble/post-quantum/ml-dsa.js.
Run esbuild 0.28.2 entry.js --bundle --format=esm --minify --legal-comments=inline --outfile=noble-mldsa.js.
fflate 0.8.2 (MIT), npm, bundled with esbuild 0.28.2 (`export { unzlibSync } from 'fflate'`, ESM, minified, `--legal-comments=inline --outfile=fflate.js`). Used by `../pdf.mjs` to inflate PDF streams.
