import { InstallFiles, Say, SincoLink, installFromStock } from './sinco';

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
  private revision = 0;
  private active?: Pair;
  private running = false;
  private disconnected = new Map<string, MIDIPort>();

  constructor(private readonly changed: () => void) {}

  get busy() { return this.running; }

  setAccess(access: MIDIAccess | undefined) {
    if (access === this.access) return;
    this.access?.removeEventListener('statechange', this.stateChange);
    this.access = access;
    this.disconnected.clear();
    this.invalidate();
    access?.addEventListener('statechange', this.stateChange);
  }

  private stateChange = (e: MIDIConnectionEvent) => {
    const port = e.port;
    if (port) {
      const key = port.type + port.id;
      if (port.state === 'disconnected') this.disconnected.set(key, port);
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
    this.invalidate();
  }

  private invalidate() {
    this.verified = undefined;
    this.revision++;
  }

  get input() { return this.access && selectPort(this.access.inputs, this.selection.input); }
  get output() { return this.access && selectPort(this.access.outputs, this.selection.output); }

  private isCurrent(pair: Pair) { return this.input === pair.input && this.output === pair.output; }

  get canInstall() {
    return !this.running && !!this.verified && !!this.access?.sysexEnabled && this.isCurrent(this.verified);
  }

  async run(install: boolean, load: () => Promise<InstallFiles>, say: Say, progress: (f: number) => void) {
    if (this.running) throw new Error('A firmware operation is already running.');
    if (install && !this.canInstall) throw new Error('Run CHECK successfully on the selected ports before installing.');
    this.invalidate();
    const revision = this.revision;
    if (!this.access?.sysexEnabled) throw new Error('Allow MIDI with SysEx in Chrome site settings and try again.');
    const { input, output } = this;
    if (!input || !output) throw new Error('Choose a connected MIDI input and output for the stock pad, then run CHECK.');
    const pair = { input, output };
    const ensureCurrent = () => {
      if (revision !== this.revision || !this.isCurrent(pair) || !this.access?.sysexEnabled) {
        throw new Error('The selected MIDI ports changed or disconnected. Reconnect the pad and run CHECK again.');
      }
    };

    this.active = pair;
    this.running = true;
    this.changed();
    try {
      const files = await load();
      ensureCurrent();
      const link = new SincoLink(input, output, ensureCurrent);
      try {
        await input.open();
        await output.open();
        ensureCurrent();
        await installFromStock(link, files, !install, say, progress);
        if (!install) {
          ensureCurrent();
          this.verified = pair;
        }
      } finally {
        link.close();
      }
    } finally {
      this.active = undefined;
      this.running = false;
      this.changed();
    }
  }
}
