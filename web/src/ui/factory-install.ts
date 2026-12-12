import { cachedStock005 } from '../stock-cache'
import { withBleDeadline } from '../ble-deadline'
import { BLE_SERVICE, bluetoothSupported, chooseBluetoothDevice, midiSupported } from '../device'
import { factoryVersion } from '../factory-device'
import { assembleFactoryImage } from '../factory-image'
import { t } from '../i18n'
import { diagnoseRcsp, installFromFactoryLoader, isStockRecoveryLoader, isStockRecoveryName, restoreStockFromLoader, transferUfw, type SelectLoader } from '../rcsp-ota'
import { app, changed, releaseBluetoothSettings } from '../state'
import { readStock005, STOCK005_BYTES } from '../stock-image'
import { h } from './dom'

let device: BluetoothDevice | undefined
let usbVersionReply = false
let version = ''
let stock: Uint8Array | undefined
let stockFile: Blob | undefined
let cacheUnavailable = false
let advancedOpen = false
let legacyOpen = false
let recoveryDevice: BluetoothDevice | undefined
let target: { version: string; image: Uint8Array } | undefined
let busy = false
let status = ''
let percent: number | undefined
const trace: string[] = []
let omitted = 0
let traceStart = 0
let logView: HTMLPreElement | undefined
let selectLoader: SelectLoader | null = null
let cancelLoader: (() => void) | undefined
let selectingLoader = false
let loaderSearchAttempted = false
export const factoryBluetoothBusy = () => busy

async function chooseLoader(unfiltered = false) {
  if (!selectLoader || selectingLoader) return
  selectingLoader = true
  try {
    const selection = selectLoader(unfiltered)
    changed()
    if (!await selection && busy)
      status = t('Loader search ended. Search again or show all Bluetooth devices.')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log(`Loader selection: ${reason}`)
    status = `${t('Choose the factory loader to continue')} · ${reason}`
  } finally {
    loaderSearchAttempted = true
    selectingLoader = false
    changed()
  }
}

function traceText() {
  const lines = trace.slice()
  if (omitted) lines.splice(60, 0, `… ${omitted} intermediate events omitted …`)
  return lines.join('\n')
}

function log(event: string) {
  if (trace.length >= 380) {
    trace.splice(60, 1)
    omitted++
  }
  trace.push(`+${((performance.now() - traceStart) / 1000).toFixed(3)}s ${event}`)
  if (logView?.isConnected) logView.textContent = traceText()
}

function beginTrace(operation: string) {
  trace.length = 0
  omitted = 0
  traceStart = performance.now()
  log(operation)
}

async function diagnose(selected: BluetoothDevice) {
  releaseBluetoothSettings(selected.id)
  beginTrace(`Read-only Bluetooth OTA diagnostic · firmware ${version}`)
  try {
    const report = await withBleDeadline(12000, () => 'Bluetooth OTA diagnostic', signal => diagnoseRcsp(selected, log, false, signal))
    if (isStockRecoveryName(selected.name) && report?.authenticated && isStockRecoveryLoader(report.info))
      await showRecovery(selected)
    else status = t('Bluetooth OTA diagnostic complete')
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function identifyRecovery(selected: BluetoothDevice) {
  const report = await withBleDeadline(12000, () => 'factory recovery check',
    signal => diagnoseRcsp(selected, log, true, signal))
  if (!isStockRecoveryName(selected.name) || !report?.authenticated || !isStockRecoveryLoader(report.info))
    throw new Error(t('The controller did not confirm factory recovery mode'))
  await showRecovery(selected)
}

async function showRecovery(selected: BluetoothDevice) {
  recoveryDevice = selected
  device = undefined
  version = ''
  status = t('Factory loader verified over Bluetooth')
  await restoreCachedFile()
}

async function recover(selected: BluetoothDevice, file: Blob, update?: { version: string; image: Uint8Array }) {
  releaseBluetoothSettings(selected.id)
  beginTrace(update ? `Install JAMboPAD ${update.version} via mandatory loader`
    : 'Restore original SMC-PAD_005 via mandatory loader')
  try {
    status = t('Checking factory loader before recovery')
    percent = 0
    changed()
    const progress = (value: number) => {
      status = t('Transferring firmware')
      percent = Math.max(percent ?? 0, Math.min(99, Math.floor(value)))
      changed()
    }
    if (update) await installFromFactoryLoader(selected, update.image, progress, log)
    else await restoreStockFromLoader(selected, file, progress, log)
    await verifyRestart(selected, update?.version ?? 'SMC-PAD_005')
    device = selected
    recoveryDevice = undefined
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function copyTrace() {
  try {
    await navigator.clipboard.writeText(traceText())
    status = t('Bluetooth OTA log copied')
  } catch {
    // The visible preformatted log remains selectable if clipboard access is denied.
    status = t('Copy unavailable. Select the Bluetooth OTA log manually.')
  }
  changed()
}

async function perform(action: () => Promise<void>) {
  if (busy || app.connectingBluetooth) return
  busy = true
  status = ''
  percent = undefined
  try {
    const work = action()
    changed()
    await work
  } catch (error) {
    status = error instanceof Error ? error.message : String(error)
  } finally {
    busy = false
    changed()
  }
}

async function connect(useUsb = false, recoveryOnly = false) {
  const selected = await chooseBluetoothDevice({
    filters: [{ name: 'SMC-PAD' }, { name: 'SMC Pad' }, { name: 'SMC PAD' }, { namePrefix: 'JAMboPAD' }],
    optionalServices: [0xae00, 0xae40, BLE_SERVICE, 0x180a, 0x180f, '03b80e5a-ede8-4b33-a751-6ce34ec4c700'],
  })
  if (!selected) return
  releaseBluetoothSettings(selected.id)
  recoveryDevice = undefined
  if (device && device.id !== selected.id && !app.units.some(unit =>
    unit.dev?.connected && unit.dev.link.bluetoothDevice?.id === device?.id)) device.gatt?.disconnect()
  device = undefined
  version = ''
  status = t('Detecting controller firmware')
  beginTrace('Detecting controller firmware')
  if (recoveryOnly) {
    await identifyRecovery(selected)
    return
  }
  // Keep the Chrome GATT session alive from the version query through AE02 setup.
  let detected: string
  try {
    detected = await factoryVersion(selected, useUsb ? true : undefined, true, useUsb)
  } catch (error) {
    if (useUsb || !isStockRecoveryName(selected.name)) throw error
    log(`Version query: ${error instanceof Error ? error.message : String(error)}`)
    try {
      await identifyRecovery(selected)
      return
    } catch (loaderError) {
      log(`Loader check: ${loaderError instanceof Error ? loaderError.message : String(loaderError)}`)
      throw loaderError
    }
  }
  if (detected !== 'SMC-PAD_005' && detected !== 'JAMboPAD_000' && !/^0\.8\.\d+$/.test(detected)) {
    selected.gatt?.disconnect()
    throw new Error(t('Unsupported firmware for factory OTA'))
  }
  version = detected
  usbVersionReply = useUsb
  device = selected
  await restoreCachedFile()
  status = ''
}

async function restoreCachedFile() {
  if (stockFile) return
  try {
    const saved = await cachedStock005()
    if (!saved) return
    // Copy legacy Android File objects into durable bytes after checking the same snapshot.
    const bytes = saved instanceof Blob ? await saved.arrayBuffer() : saved
    const snapshot = new Blob([bytes])
    stock = await readStock005(snapshot)
    stockFile = snapshot
    if (saved instanceof Blob) await persistStock(bytes)
  } catch (error) {
    log(`Local recovery image: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function persistStock(bytes: ArrayBuffer) {
  try {
    await cachedStock005(bytes)
    cacheUnavailable = false
    // The same origin/key is used by all versions. Ask Chrome to avoid storage-pressure eviction.
    void navigator.storage?.persist?.().catch(() => {})
  } catch {
    cacheUnavailable = true
  }
}

async function load(file: File) {
  if (file.size !== STOCK005_BYTES) throw new Error('Unexpected SMC-PAD_005 image size')
  const bytes = await file.arrayBuffer()
  const snapshot = new Blob([bytes])
  stock = await readStock005(snapshot)
  stockFile = snapshot
  target = undefined
  await persistStock(bytes)
}

async function prepareTarget() {
  if (target) return target
  if (!stock) throw new Error(t('Select the original SMC-PAD_005.fwsc file'))
  status = t('Preparing and verifying the JAMboPAD image')
  changed()
  const manifest = await fetch('factory005/manifest.json', { cache: 'no-cache' })
  if (!manifest.ok || !manifest.headers.get('content-type')?.includes('json')) {
    throw new Error(t('This build has no JAMboPAD factory OTA image'))
  }
  const { version, sha256, md5 } = await manifest.json()
  if (typeof version !== 'string' || !/^0\.8\.\d+$/.test(version) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5))
    throw new Error(t('Invalid JAMboPAD build manifest'))
  const response = await fetch('factory005/app.bin', { cache: 'no-cache' })
  if (!response.ok) throw new Error(t('This build has no JAMboPAD factory OTA image'))
  const data = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error(t('JAMboPAD image checksum mismatch'))
  target = { version, image: assembleFactoryImage(stock, new Uint8Array(data), md5) }
  return target
}

async function flash(selected: BluetoothDevice, image: Uint8Array, expected: string) {
  releaseBluetoothSettings(selected.id)
  beginTrace(`Bluetooth OTA · current firmware ${version} · target ${expected}`)
  // Recheck the live device. Page state may be stale after a power cycle.
  try {
    log('Reading controller firmware version before OTA')
    if (await factoryVersion(selected, version !== 'SMC-PAD_005', true, usbVersionReply) !== version)
      throw new Error(t('Controller firmware changed. Connect it again.'))
    log(`Controller confirmed ${version}`)
    status = t('Transferring firmware')
    percent = 0
    changed()
    let waitingForLoader = false
    await transferUfw(selected, image, (value, reconnecting) => {
      status = t(reconnecting
        ? selectLoader ? 'Choose the factory loader to continue' : 'Reconnecting to factory loader'
        : 'Transferring firmware')
      if (!reconnecting) {
        if (waitingForLoader) percent = 0
        percent = Math.max(percent ?? 0, Math.min(99, Math.floor(value)))
      }
      waitingForLoader = !!reconnecting
      changed()
    }, log, (next, cancel) => {
      selectLoader = next
      cancelLoader = cancel
      loaderSearchAttempted = false
      changed()
    })
    await verifyRestart(selected, expected)
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    if (selected.gatt?.connected) selected.gatt.disconnect()
    device = undefined
    version = ''
    throw error
  }
}

async function verifyRestart(selected: BluetoothDevice, expected: string) {
  log('Reading firmware version after restart')
  status = t('Verifying firmware after restart')
  changed()
  const deadline = Date.now() + 18000
  let detail = ''
  while (Date.now() + 750 < deadline) {
    await new Promise(resolve => setTimeout(resolve, 750))
    try {
      if (await factoryVersion(selected, expected !== 'SMC-PAD_005', false, false,
        Math.max(1, Math.min(5000, deadline - Date.now()))) === expected) {
        log(`Controller confirmed ${expected} after restart`)
        version = expected
        usbVersionReply = false
        status = t('Controller confirmed the installed firmware')
        percent = 100
        return
      }
    } catch (error) {
      // The controller can be offline while rebooting.
      detail = error instanceof Error ? error.message : String(error)
      log(`Version check: ${detail}`)
    }
  }
  throw new Error(`${t('Firmware version after restart could not be verified')}${detail ? ` · ${detail}` : ''}`)
}

export function factoryInstallSection(legacy: HTMLElement, legacyActive: boolean) {
  const selected = device
  const loader = recoveryDevice
  const installLabel = loader || version === 'SMC-PAD_005' ? 'Install JAMboPAD' : 'Update JAMboPAD'
  const disabled = busy || app.connectingBluetooth
  logView = trace.length ? h('pre', { class: 'log', tabindex: 0, 'aria-label': t('Bluetooth OTA log') }, traceText()) : undefined
  return h('div', { class: 'stock-install' },
    h('h3', {}, 'FACTORY 005 FIRMWARE'),
    h('p', { class: 'hint' }, 'Turn on Bluetooth on one charged SMC-PAD and unplug USB.'),
    h('div', { class: 'row' },
      h('button', { disabled: disabled || !bluetoothSupported(), onclick: () => void perform(() => connect()) }, 'CONNECT CONTROLLER'),
      h('button', { disabled: disabled || !bluetoothSupported(), onclick: () => void perform(() => connect(false, true)) },
        'FIND FACTORY 005 LOADER OVER BLUETOOTH'),
      loader ? h('span', {}, 'Factory recovery mode') :
        version ? h('span', {}, version === 'JAMboPAD_000' ? 'JAMboPAD (safe mode)' : version) : null,
    ),
    (selected || loader) && !busy && !stockFile ? h('label', { class: 'field' },
      h('span', {}, 'Select the original SMC-PAD_005.fwsc file'),
      h('input', { type: 'file', accept: '.fwsc', disabled: busy, onchange: e => {
        const input = e.target as HTMLInputElement
        const file = input.files?.[0]
        if (file) void perform(() => load(file))
      } })) : null,
    stockFile && (selected || loader) ? h('p', { class: 'hint' }, cacheUnavailable ?
      'Recovery file verified for this session. The browser could not save it.' : 'Factory recovery image verified') : null,
    h('div', { class: 'row' },
      selected || loader ? h('button', { class: loader ? '' : 'primary', disabled: disabled || !stock, onclick: () => void perform(async () => {
        const next = await prepareTarget()
        status = ''
        if (confirm(`${t(installLabel)} ${next.version}?`)) {
          if (loader) await recover(loader, stockFile!, next)
          else if (selected) await flash(selected, next.image, next.version)
        }
      }) }, t(installLabel)) : null,
      loader || selected && version !== 'SMC-PAD_005' ? h('button', { class: loader ? 'primary' : '', disabled: disabled || !stockFile, onclick: () => {
        const file = stockFile
        if (file && confirm(t('Restore SMC-PAD_005? This reinstalls the factory presets.')))
          void perform(() => loader ? recover(loader, file) : flash(selected!, stock!, 'SMC-PAD_005'))
      } }, 'Restore Stock') : null,
    ),
    selectLoader ? h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: selectingLoader, onclick: () => void chooseLoader() },
        loaderSearchAttempted ? 'SEARCH FOR FACTORY LOADER AGAIN' : 'CONTINUE INSTALLATION'),
      h('button', { disabled: selectingLoader, onclick: () => void chooseLoader(true) },
        'CHOOSE LOADER FROM ALL BLUETOOTH DEVICES'),
      h('button', { disabled: selectingLoader, onclick: () => cancelLoader?.() },
        'STOP WAITING FOR FACTORY LOADER')) : null,
    percent === undefined ? null : h('progress', { max: 100, value: percent }),
    status ? h('p', { role: 'status' }, percent === undefined ? status : `${status} · ${percent}%`) : null,
    h('details', { open: advancedOpen || legacyActive, ontoggle: e => {
      const details = e.currentTarget as HTMLDetailsElement
      if (details.isConnected) advancedOpen = details.open
    } },
      h('summary', {}, 'Advanced'),
      h('div', { class: 'row' },
        h('button', { disabled: disabled || !bluetoothSupported() || !midiSupported(), onclick: () =>
          void perform(() => connect(true)) }, 'CONNECT JAMboPAD 0.8.0 WITH USB VERSION CHECK'),
        selected ? h('button', { disabled, onclick: () => void perform(() => diagnose(selected)) },
          'CHECK BLUETOOTH OTA (READ ONLY)') : null,
        logView ? h('button', { onclick: () => void copyTrace() }, 'COPY BLUETOOTH OTA LOG') : null,
      ),
      logView,
      !loader && !selectLoader && !busy ? h('details', { open: legacyOpen || legacyActive, ontoggle: e => {
        const details = e.currentTarget as HTMLDetailsElement
        if (details.isConnected) legacyOpen = details.open
      } },
        h('summary', {}, 'open-smc-pad USB bootloader'), legacy) : null,
    ),
  )
}
