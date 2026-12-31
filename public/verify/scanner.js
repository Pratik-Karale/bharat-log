import { parseReceipt } from './verify.mjs'
const camera = document.querySelector('#camera'),
  video = camera.querySelector('video'),
  torch = camera.querySelector('#torch')
const canvas = document.createElement('canvas'),
  context = canvas.getContext('2d', { willReadFrequently: true })
export function decodeQr(rgba, width, height) {
  const qr = window.jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' })
  return qr ? Uint8Array.from(qr.binaryData) : null
}
function decode(image, max) {
  const width = image.videoWidth || image.width,
    height = image.videoHeight || image.height
  const scale = Math.min(1, max / Math.max(width, height))
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  canvas.width = 0
  const bytes = decodeQr(pixels.data, pixels.width, pixels.height)
  return bytes && parseReceipt(bytes)
}
export async function upload(file) {
  const image = await createImageBitmap(file)
  try {
    return decode(image, 1600)
  } finally {
    image.close()
    canvas.width = 0
  }
}
let session = 0
export function stop() {
  session++
  video.srcObject?.getTracks().forEach((track) => track.stop())
  video.srcObject = null
  camera.close()
  canvas.width = 0
}
camera.oncancel = stop
camera.querySelector('#cancel').onclick = stop
addEventListener('pagehide', stop)
export async function scan(success, unavailable) {
  const id = ++session
  const error = camera.querySelector('#scanError')
  error.textContent = ''
  torch.hidden = true
  camera.showModal()
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    })
    if (session !== id) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    video.srcObject = stream
    await video.play()
    const track = stream.getVideoTracks()[0]
    let lit = false
    torch.hidden = !track.getCapabilities?.().torch
    torch.onclick = async () => {
      try {
        await track.applyConstraints({ advanced: [{ torch: !lit }] })
        lit = !lit
      } catch {
        torch.hidden = true
      }
    }
    let last = 0,
      warning = -3000
    function frame(time) {
      if (session !== id) return
      if (time - last >= 125 && video.videoWidth) {
        last = time
        try {
          const receipt = decode(video, 800)
          if (receipt) {
            stop()
            success(receipt)
            return
          }
        } catch {
          if (time - warning >= 3000) {
            error.textContent = 'That QR code is not a Bharat Log receipt.'
            warning = time
          }
        }
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  } catch (e) {
    if (id === session) {
      stop()
      unavailable(
        e.name === 'NotAllowedError'
          ? 'Allow camera access in your browser settings or upload an image.'
          : 'A camera is unavailable on this device. Upload a QR image instead.',
      )
    }
  }
}
