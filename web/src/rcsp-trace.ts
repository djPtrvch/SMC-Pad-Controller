export type OtaLog = (event: string) => void;

const commands: Record<number, string> = {
  0x03: 'GET_TARGET_INFO',
  0x06: 'DISCONNECT_CLASSIC_BLUETOOTH',
  0x0b: 'CHANGE_COMMUNICATION_WAY',
  0xe1: 'GET_UPDATE_FILE_INFO',
  0xe2: 'CHECK_IF_UPGRADABLE',
  0xe3: 'ENTER_UPDATE_MODE',
  0xe4: 'EXIT_UPDATE_MODE',
  0xe5: 'REQUEST_FIRMWARE_BLOCK',
  0xe6: 'GET_UPDATE_RESULT',
  0xe7: 'REBOOT_DEVICE',
  0xe8: 'UPDATE_CONTENT_SIZE',
};

const hex = (n: number) => '0x' + n.toString(16).padStart(2, '0');
const hasHeader = (b: Uint8Array) => b[0] === 0xfe && b[1] === 0xdc && b[2] === 0xba;

export function isDiagnosticPacket(data: Uint8Array): boolean {
  if (!hasHeader(data)) {
    return (data.length === 17 && data[0] <= 1) ||
      (data.length === 5 && data.every((v, i) => v === [2, 112, 97, 115, 115][i]));
  }
  // 0x06 is the SDK's pre-authentication request to disconnect classic BT.
  // Neither it nor target information enters update mode.
  return data[3] === 0xc0 && (data[4] === 0x03 || data[4] === 0x06) &&
    data.length === 8 + ((data[5] << 8) | data[6]) && data.at(-1) === 0xef;
}

export function rcspTrace(log: OtaLog) {
  let phase = 'GATT connection';
  let rx = new Uint8Array(0);
  let frameCount = 0;
  let firstBlock = true;
  function packet(direction: 'TX' | 'RX', bytes: Uint8Array) {
    if (!hasHeader(bytes)) {
      const kind = bytes.length === 17 && bytes[0] <= 1 ? ['challenge', 'response'][bytes[0]]
        : bytes.length === 5 && bytes[0] === 2 ? 'result' : 'unrecognized packet';
      log(`${direction} auth/${kind} · ${bytes.length} B`);
      return;
    }
    const op = bytes[4];
    const command = (bytes[3] & 0x80) !== 0;
    const label = commands[op] ?? hex(op);
    if (direction === 'TX' && command && op !== 0x06) phase = `waiting for ${label} response`;
    if (direction === 'RX' && !command) phase = `received ${label} response (status ${hex(bytes[7])})`;
    if (direction === 'RX' && command && op === 0xe5) phase = 'serving firmware blocks';
    if (op === 0xe5 && !firstBlock && direction === 'TX') return;
    if (op === 0xe5 && command && frameCount++ > 12) return;
    const seq = bytes[command ? 7 : 8];
    const params = bytes.subarray(command ? 8 : 9, -1);
    // Keep result codes and file coordinates. Exclude image bytes and target-info TLVs.
    const details = (op === 0xe1 && !command || op === 0xe5 && command) && params.length >= 6
      ? ` · offset ${new DataView(params.buffer, params.byteOffset).getUint32(0)} · length ${params[4] * 256 + params[5]}`
      : !command && [0x0b, 0xe2, 0xe3, 0xe6].includes(op) && params.length
        ? ` · result ${hex(params[0])}` : '';
    log(`${direction} ${hex(op)} ${label} ${command ? 'command' : 'response'} · seq ${seq}${command ? '' : ` · status ${hex(bytes[7])}`} · ${bytes.length} B${details}`);
    if (op === 0xe5 && direction === 'TX') firstBlock = false;
  }
  return {
    phase: () => phase,
    stage(next: string) { phase = next; log(next); },
    reset() {
      rx = new Uint8Array(0);
      frameCount = 0;
      firstBlock = true;
    },
    send(data: Uint8Array) { packet('TX', data); },
    receive(data: Uint8Array) {
      if (!rx.length && data[0] !== 0xfe) { packet('RX', data); return; }
      const merged = new Uint8Array(rx.length + data.length);
      merged.set(rx);
      merged.set(data, rx.length);
      rx = merged;
      while (rx.length >= 8) {
        if (!hasHeader(rx)) {
          log(`RX malformed RCSP header · ${rx.length} B`);
          rx = new Uint8Array(0);
          return;
        }
        const size = 8 + (rx[5] * 256 + rx[6]);
        if (rx.length < size) return;
        if (rx[size - 1] === 0xef) packet('RX', rx.subarray(0, size));
        else log(`RX malformed RCSP terminator · ${size} B`);
        rx = rx.slice(size);
      }
    },
  };
}
