import { InstallFiles, InstallManifest, Say, SincoLink, installFromStock, probeStockInputs } from './sinco';
import { readStockDiagnostics } from './stock-diagnostics';

type Direction = 'input' | 'output';
type Pair = { input: MIDIInput; output: MIDIOutput };

function selectPort<T extends MIDIPort>(ports: ReadonlyMap<string, T>, id: string | null): T | undefined {
  if (id !== null) {
    const port = ports.get(id);
    return port?.state === 'connected' ? port : undefined;
  }
  const candidates = [...ports.values()].filter((port) => port.state === 'connected' && /(?:^|[^a-z0-9])private(?:$|[^a-z0-9])/i.test(port.name ?? ''));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export class StockInstall {
  private access?: MIDIAccess;
  private selection = { input: null as string | null, output: null as string | null };
  private verified?: Pair;
  private detected?: Pair;
  private revision = 0;
  private active?: Pair;
  private running = false;
  private discovering = false;
  private disconnected = new Map<string, MIDIPort>();

  constructor(private readonly changed: () => void) {}

  get busy() { return this.running; }

  setAccess(access: MIDIAccess | undefined) {
    if (access === this.access) return;
    this.access?.removeEventListener('statechange', this.stateChange);
    this.access = access;
    this.detected = undefined;
    this.disconnected.clear();
    this.invalidate();
    access?.addEventListener('statechange', this.stateChange);
  }

  private stateChange = (e: MIDIConnectionEvent) => {
    const port = e.port;
    if (port) {
      const key = port.type + port.id;
      if (port.state === 'disconnected') {
        this.disconnected.set(key, port);
        if (this.detected?.[port.type].id === port.id) this.detected = undefined;
        if (this.discovering) this.invalidate();
      }
      else this.disconnected.delete(key);
    }
    const pair = this.active ?? this.verified;
    if (pair && (!this.isCurrent(pair) || (port?.state === 'disconnected' && pair[port.type].id === port.id))) {
      this.invalidate();
    }
    this.changed();
  };

  ports(direction: Direction): MIDIPort[] {
    const ports: MIDIPort[] = [...(direction === 'input' ? this.access?.inputs.values() ?? [] : this.access?.outputs.values() ?? [])];
    return ports.concat([...this.disconnected.values()].filter((port) =>
      port.type === direction && !ports.some((current) => current.id === port.id)));
  }

  selected(direction: Direction) { return this.selection[direction]; }

  select(direction: Direction, id: string | null) {
    if (this.running || this.selection[direction] === id) return;
    this.selection[direction] = id;
    this.detected = undefined;
    this.invalidate();
  }

  private invalidate() {
    this.verified = undefined;
    this.revision++;
  }

  get input() {
    return this.access && selectPort(this.access.inputs, this.selection.input ?? this.detected?.input.id ?? null);
  }

  get output() {
    return this.access && selectPort(this.access.outputs, this.selection.output ?? this.detected?.output.id ?? null);
  }

  private isCurrent(pair: Pair) { return this.input === pair.input && this.output === pair.output; }

  get canInstall() {
    return !this.running && !!this.verified && !!this.access?.sysexEnabled && this.isCurrent(this.verified);
  }

  private async discover(access: MIDIAccess, ensureConnected: () => void, say: Say): Promise<Pair> {
    const { input, output } = this.selection;
    const inputs = [...access.inputs.values()].filter((p) => p.state === 'connected' && (input === null || p.id === input));
    const outputs = [...access.outputs.values()].filter((p) => p.state === 'connected' && (output === null || p.id === output));
    if (!inputs.length || !outputs.length) throw new Error('Choose a connected MIDI input and output for the stock pad, then run CHECK.');
    say('Looking for the stock pad using read-only SINCO queries…');
    this.discovering = true;
    try {
      const opened = await Promise.allSettled(inputs.map((p) => p.open()));
      const listening = inputs.filter((_, i) => opened[i].status === 'fulfilled');
      const pairs: Pair[] = [];
      for (const candidate of outputs) {
        try {
          const replies = await probeStockInputs(listening, candidate, ensureConnected);
          pairs.push(...replies.map((reply) => ({ input: reply, output: candidate })));
        } catch (e) {
          ensureConnected();
          say(e instanceof Error ? e.message : String(e));
        }
      }
      if (pairs.length !== 1) throw new Error(pairs.length
        ? 'Several MIDI pairs answered SINCO. Connect one stock pad or select both ports manually.'
        : 'No MIDI pair answered SINCO. Check the USB cable or select both ports manually.');
      return pairs[0];
    } finally {
      this.discovering = false;
    }
  }

  private async withLink<T>(install: boolean, say: Say, operation: (link: SincoLink) => Promise<T>, verify = false): Promise<T> {
    if (this.running) throw new Error('A firmware operation is already running.');
    if (install && !this.canInstall) throw new Error('Run CHECK successfully on the selected ports before installing.');
    let pair = install ? this.verified : undefined;
    this.invalidate();
    const revision = this.revision;
    const access = this.access;
    if (!access?.sysexEnabled) throw new Error('Allow MIDI with SysEx in Chrome site settings and try again.');
    const ensureConnected = () => {
      if (revision !== this.revision || (pair && !this.isCurrent(pair)) || !this.access?.sysexEnabled) {
        throw new Error('The selected MIDI ports changed or disconnected. Reconnect the pad and run CHECK again.');
      }
    };
    this.running = true;
    this.changed();
    try {
      if (!pair) {
        if (this.selection.input !== null && this.selection.output !== null) {
          const { input, output } = this;
          if (!input || !output) throw new Error('Choose a connected MIDI input and output for the stock pad, then run CHECK.');
          pair = { input, output };
        } else {
          this.detected = undefined;
          pair = await this.discover(access, ensureConnected, say);
          this.detected = pair;
        }
      }
      ensureConnected();
      const { input, output } = pair;
      this.active = pair;
      const link = new SincoLink(input, output, ensureConnected);
      try {
        await input.open();
        await output.open();
        ensureConnected();
        const result = await operation(link);
        ensureConnected();
        if (verify) this.verified = pair;
        return result;
      } finally {
        link.close();
      }
    } finally {
      this.active = undefined;
      this.running = false;
      this.changed();
    }
  }

  async run(install: boolean, load: () => Promise<InstallFiles>, say: Say, progress: (f: number) => void) {
    await this.withLink(install, say, async (link) => {
      const files = await load();
      await installFromStock(link, files, !install, say, progress);
    }, !install);
  }

  exportDiagnostics(load: () => Promise<InstallManifest | undefined>, say: Say, progress: (f: number) => void) {
    return this.withLink(false, say, async (link) => readStockDiagnostics(link, await load(), say, progress));
  }
}
