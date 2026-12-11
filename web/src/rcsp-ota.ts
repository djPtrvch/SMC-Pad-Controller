import { connectRcsp } from './rcsp-gatt'
import { BluetoothDevice as Peer, OTAWrapper, OtaConfig } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

// The caller verifies the target, image, and recovery path before starting.
// The updater requests UFW file ranges. Sending the two sections unsolicited
// would bypass the controller's bootloader selection and flow control.
export async function transferUfw(
  device: BluetoothDevice, image: Uint8Array, progress: (percent: number, reconnecting?: boolean) => void,
): Promise<void> {
  const peer = new Peer(device.id)
  const bytes = image.slice()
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
      if (!channel || recipient.deviceId !== peer.deviceId) return fail('RCSP peer disconnected')
      void channel.send(data).catch(fail)
    },
  })
  const closeChannel = () => channel?.close()
  const timer = setTimeout(() => fail('Factory OTA timed out'), 8 * 60 * 1000)
  const pause = () => new Promise(resolve => setTimeout(resolve, 250))
  async function attach() {
    const next = await connectRcsp(device,
      packet => sdk.onReceiveData(peer, packet),
      () => { channel = undefined; if (active) sdk.onConnectStateDisconnect(peer) })
    if (!active) { next.close(); throw new Error('Transfer ended') }
    channel = next
    sdk.onConnectStateSuccess(peer)
    const deadline = Date.now() + 10000
    while (active && channel && Date.now() < deadline) {
      if (await sdk.isRCSPInit(peer)) return
      await pause()
    }
    throw new Error('RCSP initialization failed')
  }
  async function run() {
    await attach()
    await new Promise<void>((resolve, reject) => {
      sdk.startOTA(peer, new OtaConfig(), {
        onStartOTA() {}, onExecuteDisconnectDevice() {}, onRCSPInit() {},
        onNeedReconnect: async (_, callback) => {
          progress(0, true)
          // Reuse the same browser grant. Never substitute a second paired pad.
          const deadline = Date.now() + 30000
          while (active && Date.now() < deadline) {
            await pause()
            if (channel) continue
            try { await attach() } catch { closeChannel(); continue }
            if (!active) return
            callback.onResult(peer.deviceId)
            progress(0)
            return
          }
          if (active) reject(new Error('Could not reconnect to the same controller'))
        },
        onReadData: (offset, size) => {
          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) ||
              offset < 0 || size < 0 || offset + size > bytes.length) {
            fail('Controller requested data outside the verified image')
            return undefined
          }
          return bytes.slice(offset, offset + size)
        },
        onProgress: (_, percent) => progress(percent),
        onStopOTA: resolve,
        onCancelOTA: () => reject(new Error('OTA cancelled')),
        onError: (code, message) => reject(new Error(`OTA ${code}: ${message}`)),
      })
    })
  }
  try {
    await Promise.race([failed, run()])
  } finally {
    clearTimeout(timer)
    active = false
    channel?.close()
    sdk.release()
  }
}
