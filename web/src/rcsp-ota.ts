import { connectRcsp } from './rcsp-gatt'
import { chooseBluetoothDevice } from './device'
import { withBleDeadline } from './ble-deadline'
import { authorizedLoader, loaderAdvertisement, rememberLoader, sameController, type LoaderIdentity } from './rcsp-loader'
import { readStock005 } from './stock-image'
import { isDiagnosticPacket, rcspTrace, type OtaLog } from './rcsp-trace'
import { BluetoothDevice as Peer, OTAWrapper, OtaConfig, OtaError, OtaLog as sdkLog, type OTAUpgradeCallback, type UpgradeType } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

// The caller verifies the target, image, and recovery path before starting.
// The updater requests UFW file ranges. Sending the two sections unsolicited
// would bypass the controller's bootloader selection and flow control.
type Progress = (percent: number, reconnecting?: boolean, type?: UpgradeType) => void

export type SelectLoader = (unfiltered?: boolean) => Promise<boolean>
type ChooseLoader = (select: SelectLoader | null, cancel?: () => void) => void
type RecoveryMode = { mandatoryUpgradeFlag: number; isNeedBootLoader: boolean; isSupportDoubleBackup: boolean }
type Transfer = { image: Uint8Array; progress: Progress; chooseLoader: ChooseLoader; direct?: 'stock' | 'jambopad' }

export function isStockRecoveryLoader(mode?: RecoveryMode) {
  // SDK Rt() takes the direct E3 path only after checking these two flags.
  return mode?.mandatoryUpgradeFlag === 1 && mode.isNeedBootLoader === false && mode.isSupportDoubleBackup === false
}

export function isStockRecoveryName(name?: string) {
  return /^(?:SMC[ -]PAD|JAMboPAD)(?: L(?:EFT)?| R(?:IGHT)?)?$/i.test(name?.trim() ?? '')
}

export async function restoreStockFromLoader(device: BluetoothDevice, file: Blob, progress: Progress, log: OtaLog) {
  if (!isStockRecoveryName(device.name)) throw new Error('Select the SMC Pad factory loader')
  const image = await readStock005(file)
  await runRcsp(device, { image, progress, chooseLoader: () => {}, direct: 'stock' }, log)
}

export async function installFromFactoryLoader(device: BluetoothDevice, image: Uint8Array, progress: Progress, log: OtaLog) {
  if (!isStockRecoveryName(device.name)) throw new Error('Select the SMC Pad factory loader')
  await runRcsp(device, { image, progress, chooseLoader: () => {}, direct: 'jambopad' }, log)
}

export async function transferUfw(device: BluetoothDevice, image: Uint8Array, progress: Progress, log: OtaLog, chooseLoader: ChooseLoader) {
  await runRcsp(device, { image, progress, chooseLoader }, log)
}

export function diagnoseRcsp(device: BluetoothDevice, log: OtaLog, inspectServices = false, signal?: AbortSignal) {
  return runRcsp(device, undefined, log, inspectServices, signal)
}

async function runRcsp(device: BluetoothDevice, transfer: Transfer | undefined, log: OtaLog, inspectServices = false,
  signal?: AbortSignal) {
  const trace = rcspTrace(log)
  let authenticated = false
  // Log the actual SDK authentication result, not challenge bytes or device identifiers.
  sdkLog?.setLogOption({ output: (_level, _module, _tag, message) => {
    if (message.trim() === '认证成功') {
      authenticated = true
      log('SDK authentication succeeded')
    }
    if (message.trim() === '认证失败') log('SDK authentication failed; SDK continues with target information')
    if (message.startsWith('升级异常闪退')) log('SDK caught an exception inside startOTA')
  } })
  let peer = new Peer(device.id)
  let validatingLoader = !!transfer?.direct
  let waitingForLoader = false
  let sdkReconnectExpired = false
  const bytes = transfer?.image.slice()
  let channel: Awaited<ReturnType<typeof connectRcsp>> | undefined
  let active = true
  let rejectTransfer: (reason: Error) => void = () => {}
  const failed = new Promise<never>((_, reject) => { rejectTransfer = reject })
  let rejectCandidate: ((reason: Error) => void) | undefined
  const fail = (reason: unknown) => (rejectCandidate ?? rejectTransfer)(new Error(String(reason)))
  const abort = () => fail(signal?.reason)
  signal?.addEventListener('abort', abort, { once: true })
  const sdk = new OTAWrapper({
    isUseAuth: () => true,
    isInnerReconnect: () => false,
    sanDevice: () => {}, // The SDK also calls this during successful cleanup.
    connectDevice: () => fail('Unexpected connection request'),
    disconnectDevice: () => {
      if (!waitingForLoader || !sdkReconnectExpired) channel?.close()
    },
    sendData: (recipient, data) => {
      if (!active || (waitingForLoader && !validatingLoader)) return
      if (!channel || recipient.deviceId !== peer.deviceId) return fail('RCSP peer disconnected')
      if ((!transfer || validatingLoader) && !isDiagnosticPacket(data)) {
        return fail('Read-only RCSP initialization blocked an unexpected outgoing packet')
      }
      trace.send(data)
      const sender = peer
      void channel.send(data).catch(error => {
        if (peer === sender && (!waitingForLoader || validatingLoader)) fail(error)
      })
    },
  })
  const closeChannel = () => channel?.close()
  let timer: ReturnType<typeof setTimeout> | undefined
  function armTransferTimeout() {
    timer = setTimeout(() => rejectTransfer(new Error('Factory OTA timed out')), 8 * 60 * 1000)
  }
  armTransferTimeout()
  const pause = () => new Promise(resolve => setTimeout(resolve, 250))
  async function attach(selected = device, signal?: AbortSignal) {
    const candidate = new Peer(selected.id)
    peer = candidate
    authenticated = false
    trace.reset()
    trace.stage('GATT connection and service discovery')
    const next = await connectRcsp(selected, packet => {
      trace.receive(packet)
      try { sdk.onReceiveData(candidate, packet) } catch (error) { fail(error) }
    }, () => {
      channel = undefined
      log('GATT connection closed')
      if (active) sdk.onConnectStateDisconnect(candidate)
    }, log, inspectServices, signal)
    if (signal?.aborted) { next.close(); signal.throwIfAborted() }
    if (!active) { next.close(); throw new Error('Transfer ended') }
    channel = next
    trace.stage('SDK authentication and target information')
    sdk.onConnectStateSuccess(candidate)
    const deadline = Date.now() + 10000
    while (active && channel && Date.now() < deadline) {
      if (await sdk.isRCSPInit(candidate)) {
        signal?.throwIfAborted()
        const info = sdk.getDeviceInfo?.(candidate)
        log(`RCSP initialized${info ? ` · bootloader needed=${info.isNeedBootLoader} · mandatory upgrade=${info.mandatoryUpgradeFlag} · dual bank=${info.isSupportDoubleBackup} · send MTU=${info.sendMtu} · receive MTU=${info.receiveMtu}` : ''}`)
        return info
      }
      await pause()
    }
    throw new Error('RCSP initialization failed')
  }
  async function run() {
    const initialInfo = await attach(device, signal)
    if (!transfer || !bytes) {
      log('Read-only check complete. Update mode and firmware transfer were not requested.')
      return { info: initialInfo, authenticated }
    }
    if (transfer.direct) {
      if (!authenticated || !isStockRecoveryLoader(initialInfo)) {
        throw new Error('Direct OTA requires an authenticated single-bank mandatory loader')
      }
      validatingLoader = false
      log(transfer.direct === 'stock' ? 'Confirmed mandatory loader; sending original SMC-PAD_005 UFW directly'
        : 'Confirmed mandatory loader; sending the verified JAMboPAD UFW directly')
    }
    const { progress, chooseLoader } = transfer
    trace.stage('Calling SDK startOTA (BLE, legacy reboot mode)')
    log(`Verified UFW available · ${bytes.length} B`)
    let firstRead = true
    let lastProgress = ''
    await new Promise<void>((resolve, reject) => {
      let started = false
      let startedInLoader = !!transfer.direct
      function start() {
        started = false
        sdk.startOTA(peer, new OtaConfig(), callbacks)
        if (!started) reject(new Error('SDK returned without starting OTA'))
      }
      const callbacks: OTAUpgradeCallback = {
        onStartOTA() {
          started = true
          trace.stage('SDK started OTA; requesting update file information')
        },
        onExecuteDisconnectDevice() { log('SDK requested transport disconnect') },
        onRCSPInit(_, ok) { log(`SDK RCSP init callback: ${ok}`) },
        onNeedReconnect: (info, callback) => {
          if (startedInLoader) {
            reject(new Error('Unexpected loader transition during direct recovery'))
            return
          }
          const identity: LoaderIdentity = {
            ...info,
            deviceBleMac: info.deviceBleMac ?? initialInfo?.bleAddr,
            deviceSppMac: info.deviceSppMac ?? initialInfo?.edrAddr,
          }
          const advertisement = loaderAdvertisement(identity)
          let selecting = false
          let resumed = false
          // Keep the image and identity while the user searches. The SDK has its own 80 s reconnect timer.
          clearTimeout(timer)
          waitingForLoader = true
          trace.stage(`waiting for OTA loader selection · advertisement filter=${!!advertisement}`)
          async function resume(selected: BluetoothDevice, matchedAdvertisement = false) {
            if (!active) return false
            closeChannel()
            validatingLoader = true
            const candidate = new AbortController()
            try {
              const target = await withBleDeadline(12000, trace.phase, async signal => {
                const failedCandidate = new Promise<never>((_, reject) => { rejectCandidate = reject })
                signal.addEventListener('abort', () => candidate.abort(), { once: true })
                return Promise.race([failedCandidate, attach(selected, candidate.signal)])
              })
              if (!active) return false
              if (!authenticated || target?.mandatoryUpgradeFlag !== 1)
                throw new Error('Selected device did not authenticate in OTA loader mode')
              if (!matchedAdvertisement && !sameController(device.id, selected.id, identity, target))
                throw new Error('Selected loader does not match the original controller')
              if (sdkReconnectExpired && !isStockRecoveryLoader(target))
                throw new Error('Direct OTA requires an authenticated single-bank mandatory loader')
            } catch (error) {
              candidate.abort()
              closeChannel()
              if (active) throw error
              return false
            } finally {
              rejectCandidate = undefined
              validatingLoader = false
            }
            rememberLoader(device, selected)
            resumed = true
            waitingForLoader = false
            chooseLoader(null)
            armTransferTimeout()
            progress(0)
            firstRead = true
            if (sdkReconnectExpired) {
              trace.stage('Continuing directly in the verified loader after the SDK reconnect expired')
              startedInLoader = true
              start()
            } else {
              trace.stage('Verified loader identity and mandatory OTA mode; resuming the existing transfer')
              callback.onResult(peer.deviceId)
            }
            return true
          }
          const showChooser = () => chooseLoader(async (unfiltered = false) => {
            if (!active || selecting || resumed) return false
            selecting = true
            try {
              const filter = unfiltered ? undefined : advertisement
              const selected = await chooseBluetoothDevice(filter ? {
                filters: [{ manufacturerData: [filter] }],
                optionalServices: [0xae00],
              } : { acceptAllDevices: true, optionalServices: [0xae00] })
              return !!selected && await resume(selected, !!filter)
            } finally {
              selecting = false
            }
          }, () => reject(new Error('Stopped waiting for the factory loader')))
          progress(0, true)
          void withBleDeadline(2000, () => 'checking authorized Bluetooth devices',
            () => authorizedLoader(device)).catch(() => undefined).then(async known => {
            if (!active) return
            if (known) {
              trace.stage('Connecting to the previously authorized factory loader')
              try {
                if (await resume(known)) return
              } catch (error) {
                log(`Automatic loader connection: ${error instanceof Error ? error.message : String(error)}`)
              }
            }
            if (active) {
              trace.stage('waiting for OTA loader selection')
              showChooser()
            }
          })
        },
        onReadData: (offset, size) => {
          if (firstRead) {
            firstRead = false
            log(`First SDK image read · offset ${offset} · length ${size}`)
          }
          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) ||
              offset < 0 || size < 0 || offset + size > bytes.length) {
            fail('Controller requested data outside the verified image')
            return undefined
          }
          return bytes.slice(offset, offset + size)
        },
        onProgress: (type, percent) => {
          const update = `${type} · ${Math.floor(percent)}%`
          if (update !== lastProgress) log(`SDK progress · ${update}`)
          lastProgress = update
          progress(percent, false, type)
        },
        onStopOTA: () => { log('SDK reported OTA completion'); resolve() },
        onCancelOTA: () => reject(new Error('OTA cancelled')),
        onError: (code, message) => {
          if (waitingForLoader && code === OtaError.ERR_OTA_RECONNECT_DEVICE_TIMEOUT) {
            sdkReconnectExpired = true
            trace.stage('SDK reconnect window expired; manual selection remains available for direct OTA')
            return
          }
          reject(new Error(`OTA ${code}: ${message}`))
        },
      }
      start()
    })
  }
  try {
    return await Promise.race([failed, run()])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${message} [${trace.phase()}]`, { cause: error })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    active = false
    transfer?.chooseLoader(null)
    channel?.close()
    sdk.release()
    sdkLog?.setLogOption({ output() {} })
  }
}
