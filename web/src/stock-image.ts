// The factory 005 container identified by the Uber SMC-PAD reference build.
const stock005Digest = 'e185d8e516ab7ca6f9ed552e9cd2690a19cc27e1dfe96f073ce5d043a480dca3'
export const STOCK005_BYTES = 517940

/** Return a verified UFW snapshot. Container offsets are not flash addresses. */
export async function readStock005(file: Blob): Promise<Uint8Array> {
  if (file.size !== STOCK005_BYTES) throw new Error('Unexpected SMC-PAD_005 image size')
  const container = new Uint8Array(await file.arrayBuffer())
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', container))
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  if (hex !== stock005Digest) throw new Error('Unknown SMC-PAD_005 image')

  // Each of the first twenty 48-byte records ends with one filename tag byte.
  const ufw = new Uint8Array(container.length - 20)
  for (let record = 0; record < 20; record++) {
    const start = record * 48
    ufw.set(container.subarray(start, start + 47), record * 47)
  }
  ufw.set(container.subarray(20 * 48), 20 * 47)
  return ufw
}
