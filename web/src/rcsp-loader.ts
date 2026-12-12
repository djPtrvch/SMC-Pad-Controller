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
