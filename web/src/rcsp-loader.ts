import type { ReconnectInfo } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

export type LoaderIdentity = Pick<ReconnectInfo, 'deviceBleMac' | 'deviceSppMac'>

type Addresses = { bleAddr?: string; edrAddr?: string }

function loaderKey(controller: BluetoothDevice) {
  return `jambopad-ota-loader:${controller.id}`
}

export async function authorizedLoader(controller: BluetoothDevice) {
  try {
    if (!navigator.bluetooth?.getDevices) return
    const granted = await navigator.bluetooth.getDevices()
    let id: string | null = null
    try { id = localStorage.getItem(loaderKey(controller)) } catch { /* storage is optional */ }
    const known = granted.find(device => device.id === id)
    if (known) return known
    // Permissions granted in older builds have no saved association. A single
    // previously approved stock-name candidate can be checked by RCSP identity.
    const candidates = granted.filter(device => device.id !== controller.id && /^SMC[ -]PAD$/i.test(device.name ?? ''))
    if (candidates.length === 1) return candidates[0]
  } catch {
    // The chooser remains available when the browser cannot list permissions.
  }
}

export function rememberLoader(controller: BluetoothDevice, loader: BluetoothDevice) {
  try { localStorage.setItem(loaderKey(controller), loader.id) } catch { /* optional across sessions */ }
}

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
