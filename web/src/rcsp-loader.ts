import type { ReconnectInfo } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

export type LoaderIdentity = Pick<ReconnectInfo, 'deviceBleMac' | 'deviceSppMac' | 'isSupportNewReconnectADV'>

type Addresses = { bleAddr?: string; edrAddr?: string }

function address(value?: string) {
  const compact = value?.replace(/[:-]/g, '').toLowerCase()
  return compact && /^[0-9a-f]{12}$/.test(compact) &&
    compact !== '000000000000' && compact !== 'ffffffffffff' ? compact : undefined
}

function matched(first?: string, second?: string) {
  const expected = address(first)
  return expected !== undefined && address(second) === expected
}

export function sameController(originalId: string, id: string, info: LoaderIdentity, reported: Addresses) {
  return originalId === id || matched(info.deviceBleMac, reported.bleAddr) ||
    matched(info.deviceSppMac, reported.edrAddr)
}

export function loaderAdvertisement(info: LoaderIdentity): BluetoothManufacturerDataFilter | undefined {
  // JieLi's old reconnect ADV places the EDR address after five vendor bytes.
  // The new format uses "ATOLJ", one flags byte, then the reversed BLE address.
  const modern = info.isSupportNewReconnectADV === true
  const expected = address(modern ? info.deviceBleMac : info.deviceSppMac)
  if (!expected) return
  const mac = Uint8Array.from(expected.match(/../g)!, v => parseInt(v, 16))
  const prefix = new Uint8Array(modern ? 12 : 11)
  const mask = new Uint8Array(prefix.length)
  if (modern) {
    prefix.set([0x41, 0x54, 0x4f, 0x4c, 0x4a])
    mask.fill(255, 0, 5)
    mac.reverse()
  }
  prefix.set(mac, modern ? 6 : 5)
  mask.fill(255, modern ? 6 : 5)
  return { companyIdentifier: 0x05d6, dataPrefix: prefix, mask }
}

/** Reuse the browser grant only if the original device advertises the expected loader identity. */
export async function advertisedLoader(
  device: BluetoothDevice, filter: BluetoothManufacturerDataFilter, signal: AbortSignal,
) {
  const scan = new AbortController()
  const stop = () => scan.abort()
  const timer = setTimeout(stop, 3000)
  signal.addEventListener('abort', stop, { once: true })
  try {
    if (signal.aborted) return false
    return await new Promise<boolean>(resolve => {
      scan.signal.addEventListener('abort', () => resolve(false), { once: true })
      device.addEventListener('advertisementreceived', event => {
        const data = event.manufacturerData.get(filter.companyIdentifier)
        const prefix = filter.dataPrefix
        const mask = filter.mask
        if (!(prefix instanceof Uint8Array) || !(mask instanceof Uint8Array) ||
            !data || data.byteLength < prefix.length) return
        if (prefix.every((byte, index) => ((byte ^ data.getUint8(index)) & mask[index]) === 0))
          resolve(true)
      }, { signal: scan.signal })
      void device.watchAdvertisements({ signal: scan.signal }).catch(() => resolve(false))
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    scan.abort()
  }
}
