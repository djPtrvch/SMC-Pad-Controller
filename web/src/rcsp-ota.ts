import { connectRcsp } from './rcsp-gatt'
import { isDiagnosticPacket, rcspTrace, type OtaLog } from './rcsp-trace'
import { BluetoothDevice as Peer, OTAWrapper, OtaConfig, OtaLog as sdkLog } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

// The caller verifies the target, image, and recovery path before starting.
// The updater requests UFW file ranges. Sending the two sections unsolicited
// would bypass the controller's bootloader selection and flow control.
type Progress = (percent: number, reconnecting?: boolean) => void

export function transferUfw(device: BluetoothDevice, image: Uint8Array, progress: Progress, log: OtaLog = () => {}) {
  return runRcsp(device, { image, progress }, log)
}

export function diagnoseRcsp(device: BluetoothDevice, log: OtaLog) {
  return runRcsp(device, undefined, log)
}

async function runRcsp(device: BluetoothDevice, transfer: { image: Uint8Array; progress: Progress } | undefined, log: OtaLog) {
  const trace = rcspTrace(log)
  // Log the actual SDK authentication result, not challenge bytes or device identifiers.
  sdkLog?.setLogOption({ output: (_level, _module, _tag, message) => {
    if (message.trim() === '认证成功') log('SDK authentication succeeded')
    if (message.trim() === '认证失败') log('SDK authentication failed; SDK continues with target information')
    if (message.startsWith('升级异常闪退')) log('SDK caught an exception inside startOTA')
  } })
  const peer = new Peer(device.id)
  const bytes = transfer?.image.slice()
  let channel: Awaited<ReturnType<typeof connectRcsp>> | undefined
  let active = true
  let rejectTransfer: (reason: Error) => void = () => {}
  const failed = new Promise<never>((_, reject) => { rejectTransfer = reject })
  const fail = (reason: unknown) => rejectTransfer(new Error(String(reason)))
  const sdk = new OTAWrapper({
    isUseAuth: () => true,
    isInnerReconnect: () => false,
    sanDevice: () => fail('Unexpected scan request'),
    connectDevice: () => fail('Unexpected connection request'),
    disconnectDevice: () => channel?.close(),
    sendData: (recipient, data) => {
      if (!active) return
      if (!channel || recipient.deviceId !== peer.deviceId) return fail('RCSP peer disconnected')
      if (!transfer && !isDiagnosticPacket(data)) return fail('Diagnostic blocked an unexpected outgoing packet')
      trace.send(data)
      void channel.send(data).catch(fail)
    },
  })
  const closeChannel = () => channel?.close()
  const timer = setTimeout(() => fail('Factory OTA timed out'), 8 * 60 * 1000)
  const pause = () => new Promise(resolve => setTimeout(resolve, 250))
  async function attach() {
    trace.reset()
    trace.stage('GATT connection and service discovery')
    const next = await connectRcsp(device, packet => {
      trace.receive(packet)
      try { sdk.onReceiveData(peer, packet) } catch (error) { fail(error) }
    }, () => {
      channel = undefined
      log('GATT connection closed')
      if (active) sdk.onConnectStateDisconnect(peer)
    }, log)
    if (!active) { next.close(); throw new Error('Transfer ended') }
    channel = next
    trace.stage('SDK authentication and target information')
    sdk.onConnectStateSuccess(peer)
    const deadline = Date.now() + 10000
    while (active && channel && Date.now() < deadline) {
      if (await sdk.isRCSPInit(peer)) {
        const info = sdk.getDeviceInfo?.(peer)
        log(`RCSP initialized${info ? ` · bootloader needed=${info.isNeedBootLoader} · mandatory upgrade=${info.mandatoryUpgradeFlag} · send MTU=${info.sendMtu} · receive MTU=${info.receiveMtu}` : ''}`)
        return
      }
      await pause()
    }
    throw new Error('RCSP initialization failed')
  }
  async function run() {
    await attach()
    if (!transfer || !bytes) {
      log('Read-only check complete. Update mode and firmware transfer were not requested.')
      return
    }
    const { progress } = transfer
    trace.stage('Calling SDK startOTA (BLE, legacy reboot mode)')
    log(`Verified UFW available · ${bytes.length} B`)
    let started = false
    let firstRead = true
    let lastProgress = ''
    await new Promise<void>((resolve, reject) => {
      sdk.startOTA(peer, new OtaConfig(), {
        onStartOTA() {
          started = true
          trace.stage('SDK started OTA; requesting update file information')
        },
        onExecuteDisconnectDevice() { log('SDK requested transport disconnect') },
        onRCSPInit(_, ok) { log(`SDK RCSP init callback: ${ok}`) },
        onNeedReconnect: async (info, callback) => {
          trace.stage(`waiting for OTA loader reconnect · new advertisement=${info?.isSupportNewReconnectADV ?? 'unknown'}`)
          progress(0, true)
          // Reuse the same browser grant. Never substitute a second paired pad.
          const deadline = Date.now() + 30000
          while (active && Date.now() < deadline) {
            await pause()
            if (channel) continue
            try { await attach() } catch (error) { log(`Loader reconnect failed: ${error}`); closeChannel(); continue }
            if (!active) return
            log('Loader RCSP initialized; returning connection to SDK')
            callback.onResult(peer.deviceId)
            progress(0)
            return
          }
          if (active) reject(new Error('Could not reconnect to the same controller'))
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
          progress(percent)
        },
        onStopOTA: () => { log('SDK reported OTA completion'); resolve() },
        onCancelOTA: () => reject(new Error('OTA cancelled')),
        onError: (code, message) => reject(new Error(`OTA ${code}: ${message}`)),
      })
      if (!started) reject(new Error('SDK returned without starting OTA'))
    })
  }
  try {
    await Promise.race([failed, run()])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${message} [${trace.phase()}]`, { cause: error })
  } finally {
    clearTimeout(timer)
    active = false
    channel?.close()
    sdk.release()
    sdkLog?.setLogOption({ output() {} })
  }
}
