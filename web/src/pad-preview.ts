import {
  ACT_KEYS, ACT_LAYER, ACT_MUTE, ACT_ROOT, ACT_SCALE, ACT_SEQ, ACT_TRACKS,
  LAYER_KEYS, MSG_ACTION, PADS, type Profile, isButton, isPad,
} from './protocol';

export function padPreview(profile: Profile, liveBank: number, selected?: number) {
  let bank = selected !== undefined && isPad(selected) ? Math.floor(selected / PADS) : liveBank;
  const button = selected !== undefined && isButton(selected) ? profile.ctl[selected] : undefined;
  const action = button?.type === MSG_ACTION ? button.number : undefined;
  if (action === ACT_LAYER && button) bank = button.a;
  if (action === ACT_KEYS && profile.layer[bank].type !== LAYER_KEYS)
    bank = Math.max(0, profile.layer.findIndex(layer => layer.type === LAYER_KEYS));
  return { bank, action, keyboard: action === ACT_KEYS || profile.layer[bank].type === LAYER_KEYS };
}

export function specialPadPreview(action: number | undefined, slot: number) {
  switch (action) {
    case ACT_SEQ: return { label: `STEP ${slot + 1}`, channel: 2 };
    case ACT_MUTE: return { label: `MUTE ${slot + 1}`, channel: 5 };
    case ACT_TRACKS: return { label: `TRACK ${slot + 1}`, channel: 6 };
    default: return undefined;
  }
}

export const isPickerPreview = (action: number | undefined) => action === ACT_ROOT || action === ACT_SCALE;
