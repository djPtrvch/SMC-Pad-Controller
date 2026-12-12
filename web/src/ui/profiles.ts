import { t } from '../i18n';
// PROFILES: four sets of settings on the device; pick, rename, copy, reset, export, import.
import { NAME_LEN, PROFILES, cloneProfile, defaultProfile, deserializeProfile, serializeProfile } from '../protocol';
import { changed, flushProfiles, profileEdited, report, run, unit, type Unit } from '../state';
import { download, h, pickFile, segmented } from './dom';
import { unitSwitch } from './unitswitch';

async function pushProfile(u: Unit, index: number) {
  profileEdited(u, index);
  if (u.dev) await flushProfiles(u.dev);
}

export function profilesPage(): HTMLElement {
  const u = unit();
  const active = u.hello?.active ?? 0;
  const i = u.editing;
  const p = u.profiles[i];
  const card = h('section', { class: 'card profile editing' },
    h('div', { class: 'row' },
      i === active ? h('span', { class: 'badge' }, 'ACTIVE') : h('button', {
        disabled: !u.dev,
        onclick: () => run('select', async () => {
          const dev = u.dev!;
          await flushProfiles(dev);
          await dev.select(i);
          if (u.dev === dev && u.hello) {
            u.hello.active = i;
            u.layer = u.profiles[i].startLayer;
          }
        }),
      }, 'MAKE ACTIVE'),
    ),
    h('input', {
      value: p.name, maxlength: NAME_LEN, placeholder: 'name',
      onchange: (e: Event) => {
        p.name = (e.target as HTMLInputElement).value.replace(/[^\x20-\x7e]/g, '').slice(0, NAME_LEN);
        profileEdited(u, i);
      },
    }),
    h('div', { class: 'row' },
      h('select', {
        onchange: (e: Event) => {
          const to = Number((e.target as HTMLSelectElement).value);
          if (to < 0) return;
          u.profiles[to] = cloneProfile(p);
          run('copy', () => pushProfile(u, to));
        },
      }, h('option', { value: -1 }, 'COPY TO…'), ...Array.from({ length: PROFILES }, (_, k) => k).filter((k) => k !== i).map((k) => h('option', { value: k }, `PROFILE ${k + 1}`))),
      h('button', {
        onclick: () => {
          if (!confirm(t(`Reset profile ${i + 1} to the JAMbo layout?`))) return;
          u.profiles[i] = defaultProfile(u.side);
          run('reset', () => pushProfile(u, i));
        },
      }, 'RESET'),
      h('button', { onclick: () => download(`jambopad-${u.side ? 'L' : 'R'}-${p.name || i + 1}.json`, JSON.stringify({ jambopad: 1, profile: Array.from(serializeProfile(p)) })) }, 'EXPORT'),
      h('button', {
        onclick: async () => {
          const f = await pickFile('.json,application/json');
          if (!f) return;
          try {
            const j = JSON.parse(await f.text());
            const q = deserializeProfile(Uint8Array.from(j.profile ?? []));
            if (!q) throw new Error('not a JAMboPAD profile');
            u.profiles[i] = q;
            await run('import', () => pushProfile(u, i));
          } catch (e) {
            report(e);
          }
        },
      }, 'IMPORT'),
    ),
  );
  return h('div', { class: 'page' },
    unitSwitch(),
    h('p', { class: 'hint' }, 'On the device: hold PAD BANK + KNOB BANK and tap a pad of the top row to switch profiles 1–4.'),
    segmented(u.profiles.map((_, n) => `PROFILE ${n + 1}${n === active ? ' · ●' : ''}`), i,
      selection => {
        u.editing = selection;
        u.layer = u.profiles[selection].startLayer;
        changed();
      }),
    card);
}
