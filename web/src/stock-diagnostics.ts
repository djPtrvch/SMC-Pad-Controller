import {
  FLASH_SIZE, InstallManifest, READ_CHUNK, SECTOR, Say, SincoLink, appDirHead, crc16,
  directoryDifferences, fromHex, sector0Keystream, u16, u32,
} from './sinco';

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function payload(bytes: Uint8Array<ArrayBuffer>) {
  // Encode independently of the browser's argument limit for large arrays.
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x4000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
  }
  return { length: bytes.length, sha256: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))), base64: btoa(binary) };
}

function partition(bytes: Uint8Array, address: number) {
  const name = new TextDecoder().decode(bytes.subarray(16, 28).filter((byte) => byte !== 0xff)).split('\0', 1)[0];
  return {
    address, name, offset: u32(bytes, 4), size: u32(bytes, 8), attributes: bytes[12], reserved: bytes[13],
    index: u16(bytes, 14), headerCrc16: u16(bytes, 0), headerCrcValid: crc16(bytes.subarray(2)) === u16(bytes, 0),
    dataCrc16: u16(bytes, 2), hex: hex(bytes),
  };
}

export async function readStockDiagnostics(
  link: Pick<SincoLink, 'name' | 'read'>, manifest: InstallManifest | undefined, say: Say, progress: (fraction: number) => void,
) {
  const firmware = await link.name();
  if (!/^SMC-PAD_\d+$/.test(firmware)) throw new Error('not an SMC-PAD');
  say(`stock firmware ${firmware}`);
  const flash = new Uint8Array(FLASH_SIZE);
  const ranges: { address: number; end: number }[] = [];
  const gaps: { address: number; end: number; error: string }[] = [];
  for (let address = 0; address < FLASH_SIZE;) {
    try {
      flash.set(await link.read(address, READ_CHUNK), address);
      const end = address + READ_CHUNK;
      const previous = ranges.at(-1);
      if (previous?.end === address) previous.end = end;
      else ranges.push({ address, end });
      address = end;
    } catch (e) {
      // Re-throw link or permission errors, which make it unsafe to combine further reads.
      if (!(e instanceof Error) || !/^(?:the pad refused to read|no valid reply reading) /i.test(e.message)) throw e;
      const end = (Math.floor(address / SECTOR) + 1) * SECTOR;
      gaps.push({ address, end, error: e.message });
      address = end;
    }
    if (address % SECTOR === 0) progress(address / FLASH_SIZE);
  }

  const bytesAt = (address: number, length: number) => ranges.some((r) => address >= r.address && address + length <= r.end)
    ? flash.subarray(address, address + length) : undefined;
  const sector = bytesAt(0, SECTOR);
  const sector0Candidate = sector?.map((byte, i) => byte ^ keystream[i]);
  let boot: { pointerEntryOffset: number; directoryAddress: number } | undefined;
  if (sector0Candidate) {
    try {
      const [pointerEntryOffset, directoryAddress] = appDirHead(sector0Candidate);
      boot = { pointerEntryOffset, directoryAddress };
    } catch {
      // Keep the SINCO bytes in the export even if the known sector 0 transform cannot be validated.
    }
  }

  const expectedAddress = manifest?.dest ?? 0x1000;
  const directoryAddresses = new Set([expectedAddress, ...(boot ? [boot.directoryAddress] : [])]);
  const directories = await Promise.all([...directoryAddresses].map(async (address) => {
    const partitions: ReturnType<typeof partition>[] = [];
    for (let offset = 0; offset < SECTOR; offset += 32) {
      const bytes = bytesAt(address + offset, 32);
      if (!bytes) break;
      const entry = partition(bytes, address + offset);
      partitions.push(entry);
      if (entry.index !== 0) break;
    }
    const size = partitions.length * 32;
    const directory = bytesAt(address, size) ?? new Uint8Array(0);
    const cfg = partitions.find((entry) => entry.name === 'cfg_tool.bin' && entry.headerCrcValid);
    const cfgBytes = cfg && cfg.offset >= size && cfg.size > 0 ? bytesAt(address + cfg.offset, cfg.size) : undefined;
    const expectedCfg = manifest ? fromHex(manifest.cfgTool) : undefined;
    return {
      address,
      endMarkerFound: !!partitions.at(-1)?.index,
      ...(size ? { bytes: await payload(directory) } : {}),
      // Keep the initial directory window even if an unknown firmware uses a different end marker.
      ...(bytesAt(address, SECTOR) ? { window: await payload(flash.subarray(address, address + SECTOR)) } : {}),
      partitions,
      ...(manifest && address === expectedAddress ? {
        differences: directoryDifferences(bytesAt(address, manifest.template.length * 32) ?? directory, manifest.template).map((diff) => ({
          ...diff, actual: hex(diff.actual), expected: hex(diff.expected),
        })),
      } : {}),
      ...(cfg && cfgBytes ? {
        cfgTool: {
          address: address + cfg.offset, ...(await payload(cfgBytes)),
          dataCrcValid: crc16(cfgBytes) === cfg.dataCrc16,
          ...(expectedCfg ? { matchesInstaller: hex(cfgBytes) === hex(expectedCfg) } : {}),
        },
      } : {}),
    };
  }));

  const view = (address: number, end: number) => {
    const bytes = bytesAt(address, end - address);
    return { address, end, ...(bytes ? { allFF: bytes.every((byte) => byte === 0xff) } : {}) };
  };
  if (gaps.length) say('Some flash reads failed. The export records the available regions and the gaps.');
  return {
    format: 'jambopad-stock-sinco-v1',
    firmware,
    flash: {
      command: 'SINCO 0x23, flash type 0',
      representation: 'Unmodified bytes returned by stock firmware; may include decoded regions. This is not a physical flash image.',
      encoding: 'base64; SHA-256 covers the decoded bytes of each payload',
      addressSpace: { address: 0, end: FLASH_SIZE, chunk: READ_CHUNK },
      complete: gaps.length === 0,
      gaps,
      ranges: await Promise.all(ranges.map(async ({ address, end }) => ({
        address, end, ...(await payload(flash.subarray(address, end))),
      }))),
    },
    sector0: {
      address: 0,
      ...(sector ? { sinco: await payload(sector) } : {}),
      ...(boot && sector0Candidate ? {
        ...boot,
        interpretation: 'Physical-sector candidate using the known SMC-PAD_004 transform; directory pointer verified by entry CRC16.',
        candidate: await payload(sector0Candidate),
      } : {}),
    },
    directories,
    ...(manifest ? {
      installerReference: {
        template: manifest.template,
        cfgTool: await payload(fromHex(manifest.cfgTool)),
        targetDirectory: manifest.dest,
        installer: view(manifest.installDir, manifest.stage),
        staging: view(manifest.stage, manifest.stageEnd),
      },
    } : {}),
  };
}

const keystream = sector0Keystream();
