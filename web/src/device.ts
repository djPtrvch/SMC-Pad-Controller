// Talking to a JAMboPAD over MIDI, Web Bluetooth, or the virtual device.
import { withBleDeadline } from './ble-deadline';
import {
  CMD, EV, FORMAT_VERSION, Hello, PROFILE_BYTES, Profile, REPLY, Side, deserializeProfile, pack7, packedSize, parseSysex, serializeProfile, sysex, unpack7,
} from './protocol';

export interface Link {
  name: string;
  midiInputId?: string;
  bluetoothDevice?: BluetoothDevice;
  isConnected?(): boolean;
  onDisconnect?: () => void;
  send(bytes: Uint8Array): void | Promise<void>;
  sendConfirmed?(bytes: Uint8Array): Promise<void>;
  onMessage: ((bytes: Uint8Array) => void) | null;
  close(): void;
  releaseGatt?(): Promise<void>;
}

export type DeviceEvent =
  | { kind: 'pressure'; raw: number[] }
  | { kind: 'hit'; pad: number; peak: number; linear: number; velocity: number }
  | { kind: 'identify'; control: 'pad' | 'button' | 'knob'; index: number; value: number }
  | { kind: 'profile'; index: number }
  | { kind: 'buttonMode'; profile: number; button: number; mode: number }
  | { kind: 'layer'; index: number }
  | { kind: 'bluetooth'; on: boolean }
  | { kind: 'midi'; bytes: Uint8Array }
  | { kind: 'trace'; data: Uint8Array };

export class DeviceError extends Error {}
export class DeviceDisconnected extends DeviceError {
  constructor() { super('Controller disconnected'); }
}
class DeviceTimeout extends DeviceError {}

const STATUS = ['OK', 'bad arguments', 'storage error'];

export class Device {
  private waiting = new Map<number, {
    resolve: (d: Uint8Array) => void; reject: (e: Error) => void; timer: number;
    acceptIdentifyEvent: boolean; identifyEventSeen: boolean;
  }>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  listeners = new Set<(e: DeviceEvent) => void>();
  onDisconnect?: () => void;

  constructor(readonly link: Link) {
    link.onMessage = (b) => this.receive(b);
    link.onDisconnect = () => this.disconnected();
  }

  get connected() { return !this.closed && (this.link.isConnected?.() ?? true); }

  private disconnected() {
    if (this.closed) return;
    this.close();
    this.onDisconnect?.();
  }

  private receive(b: Uint8Array) {
    const m = parseSysex(b);
    if (!m) {
      this.emit({ kind: 'midi', bytes: b });
      return;
    }
    const d = m.data;
    switch (m.cmd) {
      case 0x6a:
        this.emit({ kind: 'trace', data: d });
        return;
      case EV.PRESSURE: {
        const raw: number[] = [];
        for (let i = 0; i + 1 < d.length; i += 2) raw.push(d[i] | (d[i + 1] << 7));
        this.emit({ kind: 'pressure', raw });
        return;
      }
      case EV.HIT:
        this.emit({ kind: 'hit', pad: d[0], peak: d[1] | (d[2] << 7), linear: d[3], velocity: d[4] });
        return;
      case EV.IDENTIFY: {
        if (d.length !== 3 || d[0] > 2 || d[1] >= [16, 10, 8][d[0]]) return;
        const request = this.waiting.get(CMD.IDENTIFY);
        if (request?.acceptIdentifyEvent) request.identifyEventSeen = true;
        this.emit({ kind: 'identify', control: (['pad', 'button', 'knob'] as const)[d[0]] ?? 'pad', index: d[1], value: d[2] });
        return;
      }
      case EV.BUTTON_MODE:
        if (d.length === 3 && d[0] < 4 && d[1] < 10 && d[2] < 3)
          this.emit({ kind: 'buttonMode', profile: d[0], button: d[1], mode: d[2] });
        return;
      case EV.PROFILE:
        this.emit({ kind: 'profile', index: d[0] });
        return;
      case EV.LAYER:
        this.emit({ kind: 'layer', index: d[0] });
        return;
      case EV.BLUETOOTH:
        this.emit({ kind: 'bluetooth', on: d[0] !== 0 });
        return;
    }
    if (m.cmd & REPLY) {
      const w = this.waiting.get(m.cmd & ~REPLY);
      if (!w) return;
      this.waiting.delete(m.cmd & ~REPLY);
      clearTimeout(w.timer);
      if (d[0] !== 0) w.reject(new DeviceError(`device: ${STATUS[d[0]] ?? 'error ' + d[0]}`));
      else w.resolve(d.slice(1));
    }
  }

  private emit(e: DeviceEvent) {
    this.listeners.forEach((l) => l(e));
  }

  // one request at a time: replies are matched by command
  request(cmd: number, data: ArrayLike<number> = [], timeoutMs = 1500): Promise<Uint8Array> {
    const run = () =>
      new Promise<Uint8Array>((resolve, reject) => {
        if (!this.connected) {
          this.disconnected();
          reject(new DeviceDisconnected());
          return;
        }
        const onTimeout = () => {
          this.waiting.delete(cmd);
          if (request.identifyEventSeen) resolve(new Uint8Array());
          else reject(new DeviceTimeout('no answer from the device'));
        };
        const request = { resolve, reject, timer: window.setTimeout(onTimeout, timeoutMs),
          acceptIdentifyEvent: cmd === CMD.IDENTIFY && data[0] === 1, identifyEventSeen: false };
        this.waiting.set(cmd, request);
        const writeFailed = (error: unknown) => {
          if (this.waiting.get(cmd) !== request) return;
          this.waiting.delete(cmd);
          clearTimeout(request.timer);
          reject(error);
        };
        try {
          const bytes = sysex(cmd, data);
          // Keep profile/MIDI writes on the existing transport. Identify can use an ATT Write Response
          // as well as the firmware's own SysEx ACK on the factory settings characteristic.
          if (cmd === CMD.IDENTIFY && this.link.sendConfirmed) {
            void this.link.sendConfirmed(bytes).then(() => {
              if (this.waiting.get(cmd) !== request) return;
              // Give the distinct firmware ACK its response window after the ATT write completes.
              clearTimeout(request.timer);
              request.timer = window.setTimeout(onTimeout, timeoutMs);
            }, writeFailed);
          } else {
            void Promise.resolve(this.link.send(bytes)).catch(writeFailed);
          }
        } catch (error) {
          writeFailed(error);
        }
      });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  async hello(): Promise<Hello> {
    const d = await this.request(CMD.HELLO, [], 800);
    if (d[3] !== FORMAT_VERSION) throw new DeviceError(`the pad has firmware ${d[0]}.${d[1]}.${d[2]} (format ${d[3]}): update it (DEVICE → FIRMWARE)`);
    if (d[4] !== Side.RIGHT && d[4] !== Side.LEFT) throw new DeviceError('Controller reported an invalid side');
    return { fw: `${d[0]}.${d[1]}.${d[2]}`, format: d[3], side: d[4] as Side, active: d[5], profiles: d[6], thru: d[7], controlsOut: d[8], layer: d[9], ble: d[10] ?? 0,
      sideAssigned: d[11] === undefined ? undefined : d[11] === 1 };
  }

  async getProfile(i: number): Promise<Profile> {
    const d = await this.request(CMD.GET_PROFILE, [i]);
    const p = deserializeProfile(unpack7(d.slice(1)));
    if (!p) throw new DeviceError('unknown profile format');
    return p;
  }

  async setProfile(i: number, p: Profile): Promise<void> {
    const packed = pack7(serializeProfile(p));
    if (packed.length !== packedSize(PROFILE_BYTES)) throw new Error('profile size');
    await this.request(CMD.SET_PROFILE, [i, ...packed]);
  }

  save = () => this.request(CMD.SAVE, [], 3000).then(() => undefined);
  select = (i: number) => this.request(CMD.SELECT, [i]).then(() => undefined);
  setSide = (s: Side) => this.request(CMD.SET_SIDE, [s]).then(() => undefined);
  monitor = (on: boolean) => this.request(CMD.MONITOR, [on ? 1 : 0]).then(() => undefined);
  async identify(on: boolean) {
    try {
      await this.request(CMD.IDENTIFY, [on ? 1 : 0]);
    } catch (error) {
      if (!(error instanceof DeviceTimeout)) throw error;
      // This command sets an explicit state. A lost ACK can be recovered by sending that same state once.
      await this.request(CMD.IDENTIFY, [on ? 1 : 0]);
    }
  }
  factoryReset = () => this.request(CMD.FACTORY_RESET, [], 4000).then(() => undefined);
  bootloader = () => this.request(CMD.BOOTLOADER, [], 1500).then(() => undefined);
  setMidiOut = (thru: number, controlsOut: number) => this.request(CMD.SET_MIDI_OUT, [thru, controlsOut]).then(() => undefined);
  setBluetooth = (on: boolean) => this.request(CMD.SET_BLUETOOTH, [on ? 1 : 0]).then(() => undefined);
  setLayer = (l: number) => this.request(CMD.SET_LAYER, [l]).then(() => undefined);
  setScale(root: number, mask: number, octave: number) {
    void Promise.resolve(this.link.send(sysex(CMD.SET_SCALE, [root, mask & 127, (mask >> 7) & 31, octave]))).catch(() => {});
  }
  setRgb(pad: number, rgb: number) {
    void Promise.resolve(this.link.send(sysex(CMD.SET_RGB, [pad, (rgb >> 17) & 127, (rgb >> 9) & 127, (rgb >> 1) & 127]))).catch(() => {});
  }

  diagnostic(target: number, value: number) {
    return Promise.resolve(this.link.send(sysex(CMD.SET_RGB, [target, 0, 0, 0, value])));
  }

  private retire() {
    if (this.closed) return false;
    this.closed = true;
    this.link.onMessage = null;
    this.link.onDisconnect = undefined;
    for (const request of this.waiting.values()) {
      clearTimeout(request.timer);
      request.reject(new DeviceDisconnected());
    }
    this.waiting.clear();
    return true;
  }

  close() {
    if (this.retire()) this.link.close();
  }

  async releaseGatt() {
    if (!this.connected || !this.link.releaseGatt || !this.retire()) throw new DeviceDisconnected();
    await this.link.releaseGatt();
  }
}

// ------------------------------------------------------------------ Web MIDI

export const midiSupported = () => typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
export const usbSupported = () => typeof navigator !== 'undefined' && 'usb' in navigator;

let access: MIDIAccess | null = null;

export async function midiAccess(): Promise<MIDIAccess> {
  if (access?.sysexEnabled) return access;
  access = await navigator.requestMIDIAccess({ sysex: true });
  return access;
}

export interface PortPair { name: string; input: MIDIInput; output: MIDIOutput }

function padPortName(port: MIDIPort) {
  const name = port.name ?? '';
  if (/^SMC[ -]PAD(?:$|[^a-z0-9])/i.test(name)) return 'SMC-PAD';
  return /^JAMboPAD(?: (?:LEFT|RIGHT))?(?=$|[^a-z0-9])/i.exec(name)?.[0];
}

function auxiliaryPort(port: MIDIPort) {
  return /(?:^|[^a-z0-9])(?:Private|MCP)$/i.test(port.name ?? '');
}

/** Android exposes the product name on each cable. Find Master by its read-only JAMboPAD HELLO. */
function masterReply(inputs: MIDIInput[], output: MIDIOutput) {
  return new Promise<MIDIInput | undefined>(resolve => {
    const listeners = inputs.map(input => ({
      input,
      receive(event: Event) {
        const data = (event as MIDIMessageEvent).data;
        const message = data && parseSysex(new Uint8Array(data));
        if (message && message.cmd === (CMD.HELLO | REPLY) && message.data.length >= 12 &&
            message.data[0] === 0 && (message.data[5] === Side.RIGHT || message.data[5] === Side.LEFT))
          finish(input);
      },
    }));
    const timer = setTimeout(finish, 500);
    function finish(input?: MIDIInput) {
      clearTimeout(timer);
      for (const { input, receive } of listeners) input.removeEventListener('midimessage', receive);
      resolve(input);
    }
    for (const { input, receive } of listeners) input.addEventListener('midimessage', receive);
    try { output.send(sysex(CMD.HELLO)); } catch { finish(); }
  });
}

export async function pairMidiPorts(inputs: MIDIInput[], outputs: MIDIOutput[]): Promise<PortPair[]> {
  const pairs: PortPair[] = [];
  // Factory 005 keeps three USB cables. The 0.8.x application uses cable 0 (Master) for SysEx and MIDI.
  const pads = new Set(outputs.map(padPortName).filter(name => name !== undefined));
  for (const name of pads) {
    const padInputs = inputs.filter(port => padPortName(port) === name && !auxiliaryPort(port));
    const padOutputs = outputs.filter(port => padPortName(port) === name && !auxiliaryPort(port));
    if (padInputs.length === 1 && padOutputs.length === 1) {
      pairs.push({ name, input: padInputs[0], output: padOutputs[0] });
    } else {
      for (const output of padOutputs) {
        const available = padInputs.filter(input => !pairs.some(pair => pair.input === input));
        if (!available.length) break;
        const input = await masterReply(available, output);
        if (input) pairs.push({ name, input, output });
      }
    }
  }
  const otherOutputs = outputs.filter(port => !padPortName(port));
  const used = new Set<MIDIOutput>();
  for (const input of inputs.filter(port => !padPortName(port))) {
    const output = otherOutputs.find(o => !used.has(o) && o.name === input.name) ??
      otherOutputs.find(o => !used.has(o) && o.manufacturer === input.manufacturer);
    if (output) {
      used.add(output);
      pairs.push({ name: input.name ?? 'MIDI device', input, output });
    }
  }
  return pairs;
}

export async function midiPorts(): Promise<PortPair[]> {
  const access = await midiAccess();
  return pairMidiPorts(Array.from(access.inputs.values()), Array.from(access.outputs.values()));
}

export function midiLink(pair: PortPair): Link {
  const link: Link = {
    name: pair.name,
    midiInputId: pair.input.id,
    onMessage: null,
    isConnected: () => pair.input.state !== 'disconnected' && pair.output.state !== 'disconnected',
    send: (b) => pair.output.send(b),
    close: () => {
      pair.input.removeEventListener('midimessage', receive);
      pair.input.removeEventListener('statechange', stateChanged);
      pair.output.removeEventListener('statechange', stateChanged);
    },
  };
  function receive(event: Event) {
    const e = event as MIDIMessageEvent;
    if (e.data && link.onMessage) link.onMessage(new Uint8Array(e.data));
  }
  function stateChanged() {
    if (!link.isConnected?.()) link.onDisconnect?.();
  }
  pair.input.addEventListener('midimessage', receive);
  pair.input.addEventListener('statechange', stateChanged);
  pair.output.addEventListener('statechange', stateChanged);
  return link;
}

// ------------------------------------------------------------------ Bluetooth (Web Bluetooth)
// The pad's settings service carries the same SysEx as USB, in 20-byte pieces (firmware: JamboPad.ino).

export const BLE_SERVICE = '4a50c0f1-0b1e-4d1a-9a7d-7d4a50000001';
export const BLE_CHAR = '4a50c0f1-0b1e-4d1a-9a7d-7d4a50000002';
export const bluetoothSupported = () => typeof navigator !== 'undefined' && 'bluetooth' in navigator;

export async function chooseBluetoothDevice(options: RequestDeviceOptions) {
  try {
    return await navigator.bluetooth.requestDevice(options);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined;
    throw error;
  }
}

export function chooseSettingsDevice(extraServices: BluetoothServiceUUID[] = []) {
  return chooseBluetoothDevice({
    filters: [{ namePrefix: 'JAMboPAD' }, { name: 'SMC-PAD' }, { name: 'SMC Pad' }, { name: 'SMC PAD' }],
    optionalServices: [BLE_SERVICE, ...extraServices],
  });
}

export class SettingsServiceMissing extends DeviceError {}

// Chrome invalidates characteristic objects on GATT disconnect. A newly
// discovered characteristic on the next connection needs its own subscription.
const gattSubscriptions = new WeakSet<BluetoothRemoteGATTCharacteristic>();
export async function startGattNotifications(ch: BluetoothRemoteGATTCharacteristic, signal: AbortSignal) {
  if (!gattSubscriptions.has(ch)) {
    await ch.startNotifications();
    signal.throwIfAborted();
    gattSubscriptions.add(ch);
  }
}

export async function bluetoothLink(dev: BluetoothDevice, preserveOnMissingService = false): Promise<Link> {
  if (!dev.gatt) throw new DeviceError('Bluetooth GATT is unavailable');
  const gatt = dev.gatt;
  let stage = 'connecting to JAMboPAD';
  let open = true;
  let connectedOnce = false;
  let notification: BluetoothRemoteGATTCharacteristic | undefined;
  let link: Link | undefined;
  let buf: number[] = [];
  let failSetup: (error: Error) => void = () => {};
  const setupDisconnected = new Promise<never>((_, reject) => { failSetup = reject; });
  function clear() {
    open = false;
    buf = [];
    dev.removeEventListener('gattserverdisconnected', disconnected);
    notification?.removeEventListener('characteristicvaluechanged', onNotify);
  }
  function close() {
    if (!open) return;
    clear();
    gatt.disconnect();
  }
  function disconnected() {
    if (!open || !connectedOnce || gatt.connected) return;
    clear();
    if (link) link.onDisconnect?.();
    else failSetup(new DeviceDisconnected());
  }
  function onNotify() {
    const value = notification?.value;
    if (!open || !gatt.connected || !value) return;
    for (let i = 0; i < value.byteLength; i++) {
      const byte = value.getUint8(i);
      if (byte === 0xf0) buf = [];
      buf.push(byte);
      if (byte === 0xf7) {
        if (buf[0] === 0xf0) link?.onMessage?.(Uint8Array.from(buf));
        buf = [];
      }
    }
  }
  const checkConnected = () => {
    if (!open || !gatt.connected) {
      disconnected();
      throw new DeviceDisconnected();
    }
  };
  async function openSettings(signal: AbortSignal): Promise<Link> {
    signal.addEventListener('abort', close, { once: true });
    if (!gatt.connected) await gatt.connect();
    signal.throwIfAborted();
    connectedOnce = true;
    checkConnected();
    stage = 'discovering JAMboPAD settings service';
    const service = await gatt.getPrimaryService(BLE_SERVICE).catch(error => {
      if (preserveOnMissingService && error instanceof DOMException && error.name === 'NotFoundError' && gatt.connected)
        throw new SettingsServiceMissing(error.message);
      throw error;
    });
    signal.throwIfAborted();
    checkConnected();
    const ch = await service.getCharacteristic(BLE_CHAR);
    signal.throwIfAborted();
    checkConnected();
    notification = ch;
    ch.addEventListener('characteristicvaluechanged', onNotify);
    stage = 'enabling JAMboPAD settings notifications';
    await startGattNotifications(ch, signal);
    signal.throwIfAborted();
    checkConnected();
    // Some Web Bluetooth bridges expose the original writeValue API only.
    const write = typeof ch.writeValueWithoutResponse === 'function'
      ? ch.writeValueWithoutResponse.bind(ch) : ch.writeValue?.bind(ch);
    if (!write) throw new DeviceError('This browser does not support Bluetooth characteristic writes');
    let queue = Promise.resolve();
    function send(bytes: Uint8Array, confirmed = false) {
        const sent = queue.then(async () => {
          for (let i = 0; i < bytes.length; i += 20) {
            checkConnected();
            try {
              const chunk = bytes.slice(i, i + 20);
              if (confirmed) await ch.writeValueWithResponse(chunk);
              else await write(chunk);
              checkConnected();
            } catch (error) {
              checkConnected();
              throw error;
            }
          }
        });
        queue = sent.catch(() => {});
        return sent;
    }
    link = {
      name: dev.name ?? 'JAMboPAD (Bluetooth)',
      bluetoothDevice: dev,
      isConnected: () => open && gatt.connected,
      onMessage: null,
      send,
      sendConfirmed: ch.properties?.write && typeof ch.writeValueWithResponse === 'function'
        ? bytes => send(bytes, true) : undefined,
      async releaseGatt() {
        // Retire the settings handler and pending fragments, then let any existing
        // ATT write finish before the next owner starts discovery on this server.
        clear();
        await withBleDeadline(5000, () => 'releasing JAMboPAD settings', async signal => {
          signal.addEventListener('abort', () => gatt.disconnect(), { once: true });
          await queue;
          signal.throwIfAborted();
          if (!gatt.connected) throw new DeviceDisconnected();
        });
      },
      close,
    };
    return link;
  }

  dev.addEventListener('gattserverdisconnected', disconnected);
  try {
    return await withBleDeadline(5000, () => stage, signal =>
      Promise.race([setupDisconnected, openSettings(signal)]));
  } catch (error) {
    if (error instanceof SettingsServiceMissing) clear();
    else close();
    throw error;
  }
}
