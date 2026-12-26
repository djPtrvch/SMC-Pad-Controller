#include "jp_engine.h"
#include <string.h>
#ifdef JAMBO_FACTORY_005
#include "bt_button.h"
#endif

namespace jp {

static const int BTN_PAD_BANK = PAD_BANK_BUTTON, BTN_KNOB_BANK = 2;      // held together: the profile menu
static const uint32_t MONITOR_MS = 33;

static int clampInt(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

// ------------------------------------------------------------------ setup and storage

void Engine::begin(uint32_t nowMs) {
    (void)nowMs;
    for (int p = 0; p < PADS; p++) pressCtl[p] = PRESS_NONE;
    loadAll();
#ifdef JAMBO_FACTORY_005
    dev.ble = 1;    // Stock starts advertising on every power-up.
#endif
    applyActive();
    hal.setBluetooth(dev.ble);
    updateLeds();
}

void Engine::selectProfile(int i) {
    if (i < 0 || i >= PROFILES || i == dev.active) return;
    prepareProfileChange();
    dev.active = (uint8_t)i;
    applyActive();
    saveDevice();
    uint8_t ev[1] = {(uint8_t)i};
    sendSysex(EV_PROFILE, ev, 1);
}

void Engine::setBluetooth(bool on) {
    dev.ble = on ? 1 : 0;
#ifndef JAMBO_FACTORY_005
    saveDevice();
#endif
    hal.setBluetooth(on);
    ledDirty = true;
    uint8_t ev[1] = {dev.ble};
    sendSysex(EV_BLUETOOTH, ev, 1);
}

void Engine::loadAll() {
    static uint8_t buf[PROFILE_BYTES];
    if (hal.storeRead(STORE_DEVICE, buf, DEVICE_BYTES) != DEVICE_BYTES || !deserializeDevice(buf, dev)) {
        defaultDevice(dev);
    }
    for (int i = 0; i < PROFILES; i++) {
        if (hal.storeRead(STORE_DEVICE + 1 + i, buf, PROFILE_BYTES) != PROFILE_BYTES ||
            !deserializeProfile(buf, prof[i])) {
            defaultProfile(prof[i], (Side)dev.side);
        } else storedProfiles |= 1u << i;
        profileDirty[i] = false;
    }
}

bool Engine::saveDevice() {
    uint8_t buf[DEVICE_BYTES];
    serializeDevice(dev, buf);
    return hal.storeWrite(STORE_DEVICE, buf, DEVICE_BYTES) == DEVICE_BYTES;
}

bool Engine::saveProfile(int i) {
    static uint8_t buf[PROFILE_BYTES];
    serializeProfile(prof[i], buf);
    bool ok = hal.storeWrite(STORE_DEVICE + 1 + i, buf, PROFILE_BYTES) == PROFILE_BYTES;
    if (ok) {
        storedProfiles |= 1u << i;
        profileDirty[i] = false;
    }
    return ok;
}

void Engine::applyActive() {
    const Profile &p = prof[dev.active];
    buildVelocityLut(p.sens, lut);
    baseLayer = curLayer = p.startLayer;
    applyMode();
    resetKnobs();
    applyKeys();
}

static bool sameBinding(const Control &a, const Control &b) {
    return memcmp(&a, &b, offsetof(Control, a)) == 0;
}

void Engine::prepareProfileChange(const Profile *next) {
    const Profile &p = prof[dev.active];
    // A held note must be released on its old assignment, even if the new
    // profile uses a different channel, message type or physical mode.
    for (int pad = 0; pad < PADS; ++pad) {
        const int ctl = pressCtl[pad];
        if (ctl == PRESS_KEYS || (ctl >= 0 && (!next || !sameBinding(p.ctl[ctl], next->ctl[ctl]))))
            padOff(pad);
    }
    for (int b = 0; b < BUTTONS; ++b) {
        const int ctl = CTL_BUTTON0 + b;
        const Control &x = p.ctl[ctl];
        if (next && sameBinding(x, next->ctl[ctl])) continue;
        if (x.type == MSG_ACTION) {
            if (btnSent[b] || toggled[ctl]) sendChannelButton(b, x.mode, false);
        } else if (btnSent[b]) controlRelease(ctl);
        btnSent[b] = false;
    }
    if (!next) {
#ifndef JAMBO_FACTORY_005
        memset(rgbOverrideOn, 0, sizeof rgbOverrideOn);
#endif
        modeDepth = 0;
    }
    else for (int i = modeDepth - 1; i >= 0; --i) {
        const int b = modeButtons[i];
        const int c = CTL_BUTTON0 + b;
        const bool changed = b == SCALE_SHORTCUT ? modeBehavior(p, b) != modeBehavior(*next, b)
            : !sameBinding(p.ctl[c], next->ctl[c]) || p.ctl[c].a != next->ctl[c].a;
        if (changed) removeModeButton(i);
    }
    cancelSequencerPads();
    lengthPad = -1;
    for (int c = 0; c < CTL_KNOB0; ++c) {
        if (next && sameBinding(p.ctl[c], next->ctl[c])) continue;
        toggled[c] = false;
        hostVal[c] = 0;
    }
}

void Engine::applyKeys() {
    const Profile &p = prof[dev.active];
    if (p.keys.followHost && hostScale) {
        keyRoot = hostRoot; keyMask = hostMask; keyOctave = hostOctave;
    } else {
        keyRoot = p.keys.root; keyMask = SCALE_MASKS[p.keys.scale]; keyOctave = p.keys.octave;
    }
    ledDirty = true;
}

void Engine::resetKnobs() {
    const Profile &p = prof[dev.active];
    for (int k = 0; k < KNOBS; k++) {
        const Control &x = p.ctl[CTL_KNOB0 + k];
        knobVal[k] = x.a < x.b ? x.a : x.b;
    }
}

void Engine::releaseKeys() {
    for (int pad = 0; pad < PADS; ++pad)
        if (pressCtl[pad] == PRESS_KEYS) padOff(pad);
}

void Engine::setLayer(int L) {
    if (L < 0 || L >= LAYERS || prof[dev.active].layer[L].type == LAYER_OFF) return;
    baseLayer = L;
    applyMode();
}

void Engine::applyMode() {
    const auto &p = prof[dev.active];
    int layer = baseLayer;
    int mode = 0, button = -1;
    if (modeDepth) {
        button = modeButtons[modeDepth - 1];
        if (button == SCALE_SHORTCUT) mode = ACT_SCALE;
        else {
            const Control &x = p.ctl[CTL_BUTTON0 + button];
            mode = x.number;
            if (mode == ACT_LAYER && p.layer[x.a].type != LAYER_OFF) layer = x.a;
        }
    }
    if (mode != padMode || layer != curLayer) {
        releaseKeys();
        cancelSequencerPads();
        memset(menuPad, 0, sizeof menuPad);
        lengthPad = -1;
    }
    const bool muteChanged = (mode == ACT_MUTE) != (padMode == ACT_MUTE);
    padMode = mode;
    if (soloMode && muteChanged) sendMuteMode();
    rootPick = mode == ACT_ROOT ? button : -1;
    scalePick = mode == ACT_SCALE ? button : -1;
    ledDirty = true;
    if (layer != curLayer) {
        curLayer = layer;
        uint8_t ev = (uint8_t)layer;
        sendSysex(EV_LAYER, &ev, 1);
    }
}

__attribute__((noinline)) void Engine::sendMuteMode() {
    const uint8_t active = soloMode && padMode == ACT_MUTE;
    sendSysex(EV_MUTE_MODE, &active, 1);
}

uint8_t Engine::modeBehavior(const Profile &p, int button) const {
    return button == SCALE_SHORTCUT ? p.ctl[CTL_BUTTON0 + BTN_PAD_BANK].b : p.ctl[CTL_BUTTON0 + button].mode;
}

__attribute__((noinline)) void Engine::removeModeButton(int index) {
    memmove(modeButtons + index, modeButtons + index + 1, --modeDepth - index);
}

void Engine::modeButton(int button, bool down) {
    const Profile &p = prof[dev.active];
    const uint8_t behavior = modeBehavior(p, button);
    int index = 0;
    while (index < modeDepth && modeButtons[index] != button) ++index;
    if (behavior == MODE_SWITCH) {
        if (!down || (index < modeDepth && index == modeDepth - 1)) return;
        int held = 0;
        for (int i = 0; i < modeDepth; ++i)
            if (modeBehavior(p, modeButtons[i]) == MODE_MOMENTARY)
                modeButtons[held++] = modeButtons[i];
        modeDepth = held;
        modeButtons[modeDepth++] = button;
    } else if (index < modeDepth) {
        if (down && behavior == MODE_MOMENTARY) return;
        removeModeButton(index);
    } else {
        if (!down) return;
        modeButtons[modeDepth++] = button;
    }
    applyMode();
}

const Layer &Engine::keyboardLayer() const {
    const Profile &p = prof[dev.active];
    if (p.layer[curLayer].type == LAYER_KEYS) return p.layer[curLayer];
    for (const Layer &l : p.layer) if (l.type == LAYER_KEYS) return l;
    return p.layer[0];
}

int Engine::gridSlot(int pad) const {
    int row, col;
    padPosition((Side)dev.side, pad, row, col);
    return row * 4 + col;
}

void Engine::cancelSequencerPads() {
    for (int slot = 0; slot < PADS; ++slot)
        if (seqDown & (1u << slot)) sendSpecialCC(slot, 1);
    seqDown = 0;
}

void Engine::sendSpecialCC(int slot, uint8_t value) {
    const uint16_t mapping = specialMapping(prof[dev.active], (Side)dev.side, padMode);
    send(0xB0 | (mapping >> 8), (uint8_t)mapping + slot, value, 3);
}

void Engine::specialPad(int pad, uint32_t now) {
    const int slot = gridSlot(pad);
    if (padMode == ACT_SEQ) {
        const int first = padAt((Side)dev.side, 0, 0);
        if (slot != 0 && padState[first] == PAD_HELD && menuPad[first]) {
            const bool samePage = lengthContext == projectContext;
            const bool doubleTap = lengthPad == slot && now - lengthAt <= 400;
            // JAMbo copies the held first step on the first tap, then undoes that copy
            // if a second tap changes the length. An out-of-range pad only sets length.
            const bool copy = samePage && !doubleTap && (seqDown & 1) && slot < stepCount;
            if (!copy && (seqDown & 1)) {
                sendSpecialCC(0, 1);
                seqDown &= ~1u;
            }
            if (!samePage) return;
            if (doubleTap) {
                const uint8_t length[] = {uint8_t(slot + 1), lengthContext};
                sendSysex(EV_LENGTH, length, lengthContext == 127 ? 1 : 2);
                lengthPad = -2;
                return;
            }
            lengthPad = slot;
            lengthAt = now;
            if (!copy) return;
        }
        if (slot == 0) {
            menuPad[pad] = true;
            lengthPad = -1;
            lengthContext = projectContext;
        }
        if (projectPort != PORTS && slot >= stepCount) return;
        seqDown |= 1u << slot;
        sendSpecialCC(slot, 127);
        return;
    }
    if (projectPort != PORTS && slot >= tracks) return;
    sendSpecialCC(slot, 127);
    sendSpecialCC(slot, 0);
}

// ------------------------------------------------------------------ pads

void Engine::padSample(int pad, uint16_t raw, uint32_t nowMs) {
    if (pad < 0 || pad >= PADS) return;
    padRaw[pad] = raw;
    const Sensitivity &s = prof[dev.active].sens;
#ifdef JAMBO_FACTORY_005
    auto edge = [this, pad, nowMs](uint8_t vel) { padEdge(pad, vel, nowMs); };
#else
    auto edge = [this, pad, nowMs](uint8_t vel) {
        if (vel) padOn(pad, vel, nowMs);
        else padOff(pad);
    };
#endif
    switch (padState[pad]) {
        case PAD_IDLE:
            if (raw > s.onThreshold) {
                padState[pad] = PAD_ATTACK;
                padT0[pad] = nowMs;
                padPeak[pad] = raw;
                if (padMode >= ACT_SEQ) {
                    padState[pad] = PAD_HELD;
                    edge(lut[linearVelocity(s, pad, raw)]);
                }
            }
            break;
        case PAD_ATTACK:
            if (raw > padPeak[pad]) padPeak[pad] = raw;
            if (nowMs - padT0[pad] >= s.attackMs || raw < s.offThreshold) {
                uint8_t lin = linearVelocity(s, pad, padPeak[pad]);
                uint8_t vel = lut[lin];
                padState[pad] = PAD_HELD;
                if (monitor) {
                    uint8_t ev[5] = {(uint8_t)pad, (uint8_t)(padPeak[pad] & 0x7F), (uint8_t)(padPeak[pad] >> 7), lin, vel};
                    sendSysex(EV_HIT, ev, 5);
                }
                edge(vel);
                if (raw < s.offThreshold) {
                    padState[pad] = PAD_IDLE;
                    edge(0);
                }
            }
            break;
        case PAD_HELD: {
            if (raw < s.offThreshold) {
                padState[pad] = PAD_IDLE;
                edge(0);
                break;
            }
            // aftertouch: only for notes
            bool isNote = pressCtl[pad] == PRESS_KEYS ||
                          (pressCtl[pad] >= 0 && prof[dev.active].ctl[pressCtl[pad]].type == MSG_NOTE);
            if (s.atMode == AT_OFF || !isNote) break;
            uint8_t lvl = pressureLevel(s, pad, raw);
            if (lvl == atLast[pad] || nowMs - atAt[pad] < s.atIntervalMs) break;
            atLast[pad] = lvl;
            atAt[pad] = nowMs;
            if (s.atMode == AT_POLY) send(0xA0 | sentCh[pad], sentNote[pad], lvl, 3);
            else sendChannelAt(sentCh[pad]);
            break;
        }
    }
}

#ifdef JAMBO_FACTORY_005
void Engine::padEdge(int pad, uint8_t vel, uint32_t now) {
    if (vel) padOn(pad, vel, now);
    else padOff(pad);
    trace(0, pad, gridSlot(pad), vel);
}

void Engine::trace(uint8_t kind, int index, int logical, int value) {
    if (tracePort == PORTS) return;
    const uint32_t rgb = kind == 0 ? padColor(index) : 0;
    uint8_t data[] = {dev.side, kind, uint8_t(index), uint8_t(logical), padMode, uint8_t(value),
        traceMidi[0], traceMidi[1], traceMidi[2], traceMidi[3],
        kind == 0 ? hal.ledIndex(index) : uint8_t(127),
        uint8_t(rgb >> 17), uint8_t((rgb >> 9) & 127), uint8_t((rgb >> 1) & 127),
        uint8_t(((rgb >> 14) & 4) | ((rgb >> 7) & 2) | (rgb & 1))};
    sendSysex(EV_TRACE, data, sizeof data);
    traceMidi[0] = 0;
}
#endif

void Engine::sendChannelAt(uint8_t ch) {
    uint8_t mx = 0;
    for (int p = 0; p < PADS; p++) if (padState[p] == PAD_HELD && pressCtl[p] != PRESS_NONE && atLast[p] > mx) mx = atLast[p];
    if (mx != channelAt) {
        channelAt = mx;
        send(0xD0 | ch, mx, 0, 2);
    }
}

void Engine::padOn(int pad, uint8_t vel, uint32_t now) {
    ledDirty = true;
    pressCtl[pad] = PRESS_NONE;
    atLast[pad] = 0;
    if (identify) {
        uint8_t ev[3] = {0, (uint8_t)pad, vel};
        sendSysex(EV_IDENTIFY, ev, 3);
        return;
    }
    if (menu) {
        menuPad[pad] = true;
        int slot = menuSlot(pad);
        if (slot >= 0) selectProfile(slot);
        return;
    }
#ifdef JAMBO_FACTORY_005
    const int band = gridSlot(pad);
    if (eqPads && dev.side == SIDE_RIGHT && band < 8) {
        menuPad[pad] = true;
        const uint8_t event = uint8_t(8 + band);
        sendSysex(EV_BT_SHORTCUT, &event, 1);
        return;
    }
#endif
    if (scalePick >= 0) {
        menuPad[pad] = true;                        // no MIDI for this press
        int k = rootSlot(pad);
        if (k >= 0 && k < SCALE_COUNT) {
            releaseKeys();
            keyMask = SCALE_MASKS[k];
            ledDirty = true;
            uint8_t ev[3] = {(uint8_t)k, (uint8_t)(keyMask & 0x7F), (uint8_t)(keyMask >> 7)};
            sendSysex(EV_SCALE, ev, 3);             // the app can follow (docs/jambo.md)
        }
        return;
    }
    if (rootPick >= 0) {
        menuPad[pad] = true;                        // no MIDI for this press
        int k = rootSlot(pad);
        if (k >= 0) {
            releaseKeys();
            keyRoot = (uint8_t)k;
            ledDirty = true;
            uint8_t ev[1] = {(uint8_t)k};
            sendSysex(EV_ROOT, ev, 1);              // the app can follow (docs/jambo.md)
        }
        return;
    }
    const Profile &p = prof[dev.active];
    if (padMode >= ACT_SEQ) { specialPad(pad, now); return; }
    if (padMode == ACT_KEYS || p.layer[curLayer].type == LAYER_KEYS) {
        const Layer &l = keyboardLayer();
        int row, col, kind;
        padPosition((Side)dev.side, pad, row, col);
        int note = keysNote(l, keyRoot, keyMask, keyOctave, row, col, kind, padMode == ACT_KEYS);
        if (note < 0) return;
        pressCtl[pad] = PRESS_KEYS;
        sentCh[pad] = l.channel;
        sentNote[pad] = (uint8_t)note;
#ifdef JAMBO_FACTORY_005
        sendKey(pad, vel);
#else
        send(0x90 | l.channel, (uint8_t)note, vel, 3);
#endif
        return;
    }
    int ctl = curLayer * PADS + pad;
    const Control &x = p.ctl[ctl];
    if (x.type == MSG_OFF) return;
    pressCtl[pad] = (int16_t)ctl;
    sentCh[pad] = x.channel;
    sentNote[pad] = x.number;
    controlPress(ctl, vel);
}

void Engine::padOff(int pad) {
    ledDirty = true;
    if (identify) {
        uint8_t ev[3] = {0, (uint8_t)pad, 0};
        sendSysex(EV_IDENTIFY, ev, 3);
    }
    if (padMode == ACT_SEQ) {
        const int slot = gridSlot(pad);
        if (seqDown & (1u << slot)) {
            seqDown &= ~(1u << slot);
            sendSpecialCC(slot, 0);
        }
        if (slot == 0 && menuPad[pad]) lengthPad = -1;
    }
    if (menuPad[pad]) {
        menuPad[pad] = false;
        return;
    }
    int16_t was = pressCtl[pad];
    if (was == PRESS_NONE) return;
    const Sensitivity &s = prof[dev.active].sens;
    if (s.atMode == AT_POLY && atLast[pad] > 0) send(0xA0 | sentCh[pad], sentNote[pad], 0, 3);
    atLast[pad] = 0;
    pressCtl[pad] = PRESS_NONE;
    if (s.atMode == AT_CHANNEL) sendChannelAt(sentCh[pad]);
    if (was == PRESS_KEYS) {
#ifdef JAMBO_FACTORY_005
        sendKey(pad, 0);
#else
        send(0x80 | sentCh[pad], sentNote[pad], 0, 3);
#endif
    } else controlRelease(was);
}

// ------------------------------------------------------------------ buttons and knobs

#ifdef JAMBO_FACTORY_005
__attribute__((noinline)) void Engine::sendKey(int pad, uint8_t velocity) {
    const uint8_t key[] = {sentCh[pad], sentNote[pad]};
    sendSysex(EV_KEY_NOTE, key, sizeof key);
    send((velocity ? 0x90 : 0x80) | key[0], key[1], velocity, 3);
}

bool Engine::allowsModeSwitch(int button) const {
    return activeProfile().ctl[CTL_BUTTON0 + button].d & ALLOW_MODE_SWITCH;
}

void Engine::scaleShortcut(bool down) {
    if (down || modeBehavior(activeProfile(), SCALE_SHORTCUT) == MODE_MOMENTARY)
        modeButton(SCALE_SHORTCUT, down);
}

__attribute__((noinline)) void Engine::toggleButtonMode(int button) {
    const int ctl = CTL_BUTTON0 + button;
    Control &x = prof[dev.active].ctl[ctl];
    const uint8_t previous = x.mode;
    x.mode = previous == MODE_MOMENTARY ? (x.type == MSG_ACTION ? MODE_SWITCH : MODE_TOGGLE) : MODE_MOMENTARY;
    if (!saveProfile(dev.active)) {
        x.mode = previous;
        return;
    }
    for (int i = 0; i < modeDepth; ++i) {
        if (modeButtons[i] != button) continue;
        removeModeButton(i);
        applyMode();
        break;
    }
    if (toggled[ctl]) {
        if (x.type == MSG_ACTION) sendChannelButton(button, previous, false);
        else sendMessage(ctl, false, 0);
        toggled[ctl] = false;
    }
    const uint8_t event[] = {dev.active, uint8_t(button), x.mode};
    sendSysex(EV_BUTTON_MODE, event, sizeof event);
    ledDirty = true;
}

void Engine::buttonEvent(int button, bool down, uint32_t nowMs) {
    scanButton(button, down, nowMs);
    if (tracePort == PORTS) return;
    trace(1, button, buttonSlot((Side)dev.side, button), down ? 127 : 0);
}
void Engine::scanButton(int button, bool down, uint32_t nowMs) {
#else
void Engine::buttonEvent(int button, bool down, uint32_t nowMs) {
#endif
    (void)nowMs;
    if (button < 0 || button >= BUTTONS || btnDown[button] == down) return;
    btnDown[button] = down;
    ledDirty = true;
    checkMenu();
    int ctl = CTL_BUTTON0 + button;
    if (!down && btnSent[button]) {
        btnSent[button] = false;
        const auto &x = activeProfile().ctl[ctl];
        if (x.type == MSG_ACTION) sendChannelButton(button, x.mode, false);
        else controlRelease(ctl);
    }
    if (!down) {
        const Control &x = prof[dev.active].ctl[ctl];
        if (x.type == MSG_ACTION && isPadModeAction(x.number) && x.mode == MODE_MOMENTARY)
            modeButton(button, false);
    }
    if (identify) {
        uint8_t ev[3] = {1, (uint8_t)button, (uint8_t)(down ? 127 : 0)};
        sendSysex(EV_IDENTIFY, ev, 3);
        return;
    }
#ifdef JAMBO_FACTORY_005
    if (button == factory005::BluetoothButton) return;
#endif
    const Control &x = prof[dev.active].ctl[ctl];
    if (x.type == MSG_ACTION) {
        if (isPadModeAction(x.number)) {
            if (down) modeButton(button, true);
        } else if (isChannelAction(x.number)) {
            if (down) channelButton(button);
        } else if (down) {
            buttonAction(x);
        }
        return;
    }
    if (down) {
        controlPress(ctl, 127);
        btnSent[button] = true;
    }
}

void Engine::sendChannelButton(int button, uint8_t mode, bool on) {
    const Control &x = activeProfile().ctl[CTL_BUTTON0 + button];
    const uint8_t event[] = {uint8_t(x.number - ACT_MIX), mode, on, uint8_t(button)};
    sendSysex(EV_CHANNEL_BUTTON, event, sizeof event);
}

void Engine::channelButton(int button) {
    const int ctl = CTL_BUTTON0 + button;
    const Control &x = activeProfile().ctl[ctl];
    bool on = true;
    if (x.mode == MODE_TOGGLE) {
        on = channelSelection >= 16 ? (channelSelection & 15) != x.number : !toggled[ctl];
        toggled[ctl] = on;
    }
    else if (x.mode == MODE_SWITCH && channelSelection < 16) channelSelection = x.number;
    btnSent[button] = x.mode == MODE_MOMENTARY;
    sendChannelButton(button, x.mode, on);
}

void Engine::buttonAction(const Control &x) {
    switch (x.number) {
        case ACT_OCT_UP:
        case ACT_OCT_DOWN: {
            uint8_t octave = (uint8_t)clampInt(keyOctave + (x.number == ACT_OCT_UP ? 1 : -1), 0, 7);
            if (octave != keyOctave) {
                releaseKeys();
                keyOctave = octave;
                ledDirty = true;
                sendSysex(EV_OCTAVE, &keyOctave, 1);
            }
            break;
        }
        case ACT_BLUETOOTH: setBluetooth(!dev.ble); break;
        case ACT_PROFILE: selectProfile(x.a); break;
        default: break;
    }
}

void Engine::checkMenu() {
    bool open = btnDown[BTN_PAD_BANK] && btnDown[BTN_KNOB_BANK];
    if (open != menu) {
        menu = open;
        ledDirty = true;
    }
}

int Engine::rootSlot(int pad) const {
    int row, col;
    padPosition((Side)dev.side, pad, row, col);
    return row > 0 ? (3 - row) * 4 + col : -1;
}

int Engine::menuSlot(int pad) const {
    int row, col;
    padPosition((Side)dev.side, pad, row, col);
    return row == 0 ? col : -1;
}

#ifdef JAMBO_FACTORY_005
void Engine::knobEvent(int knob, int delta) {
    scanKnob(knob, delta);
    if (tracePort == PORTS) return;
    int row, col;
    knobPosition((Side)dev.side, knob, row, col);
    trace(2, knob, row * 2 + col, clampInt(delta + 64, 0, 127));
}
void Engine::scanKnob(int knob, int delta) {
#else
void Engine::knobEvent(int knob, int delta) {
#endif
    if (knob < 0 || knob >= KNOBS || delta == 0) return;
    if (identify) {
        uint8_t ev[3] = {2, (uint8_t)knob, (uint8_t)clampInt(64 + delta, 0, 127)};
        sendSysex(EV_IDENTIFY, ev, 3);
        return;
    }
    const Control &x = prof[dev.active].ctl[CTL_KNOB0 + knob];
    if (x.type == MSG_OFF) return;
    int d = delta * x.c;
    if (x.mode == KNOB_ABS) {
        int lo = x.a < x.b ? x.a : x.b, hi = x.a < x.b ? x.b : x.a;
        if (x.a > x.b) d = -d;
        int v = clampInt(knobVal[knob] + d, lo, hi);
        if (v == knobVal[knob]) return;
        knobVal[knob] = (uint8_t)v;
        send(0xB0 | x.channel, x.number, (uint8_t)v, 3);
        return;
    }
    if (x.a > x.b) d = -d;
    d = clampInt(d, -63, 63);
    uint8_t v;
    if (x.mode == KNOB_REL64) v = (uint8_t)(64 + d);
    else if (x.mode == KNOB_REL2C) v = (uint8_t)(d < 0 ? 128 + d : d);
    else v = (uint8_t)(d < 0 ? 64 - d : d);         // signed bit: 1 up, 65 down
    send(0xB0 | x.channel, x.number, v, 3);
}

// ------------------------------------------------------------------ MIDI out

void Engine::controlPress(int ctl, uint8_t value) {
    const Profile &p = prof[dev.active];
    const Control &x = p.ctl[ctl];
    if (x.type == MSG_OFF || x.type == MSG_ACTION) return;
    if (x.mode == MODE_TOGGLE) {
        toggled[ctl] = !toggled[ctl];
        if (p.ledMode == LED_BOTH) hostVal[ctl] = 0;
        sendMessage(ctl, toggled[ctl], value);
    } else {
        sendMessage(ctl, true, value);
    }
}

void Engine::controlRelease(int ctl) {
    const Control &x = prof[dev.active].ctl[ctl];
    if (x.mode == MODE_TOGGLE) return;
    sendMessage(ctl, false, 0);
}

void Engine::sendMessage(int ctl, bool on, uint8_t value) {
    const Control &x = prof[dev.active].ctl[ctl];
    switch (x.type) {
        case MSG_NOTE:
            if (on) send(0x90 | x.channel, x.number, value ? value : 1, 3);
            else send(0x80 | x.channel, x.number, 0, 3);
            break;
        case MSG_CC:
            send(0xB0 | x.channel, x.number, on ? (value ? value : 1) : 0, 3);
            break;
        case MSG_PC:
            if (on) send(0xC0 | x.channel, x.number, 0, 2);
            break;
        default:
            break;
    }
}

static bool isNoteStatus(uint8_t status) {
    return (status & 0xE0) == 0x80;
}

void Engine::send(uint8_t status, uint8_t d1, uint8_t d2, int len) {
    uint8_t m[3] = {status, (uint8_t)(d1 & 0x7F), (uint8_t)(d2 & 0x7F)};
#ifdef JAMBO_FACTORY_005
    if (tracePort != PORTS && !traceMidi[0]) {
        traceMidi[0] = status >> 4; traceMidi[1] = status & 15;
        traceMidi[2] = m[1]; traceMidi[3] = m[2];
    }
#endif
    hal.midiOut(m, len);
    if (dev.controlsOut && dev.thru != THRU_CLOCK_ONLY &&
        (dev.thru != THRU_NOTES || isNoteStatus(status))) hal.dinOut(m, len);
}

void Engine::sendSysex(uint8_t cmd, const uint8_t *payload, int len) {
    static uint8_t buf[SYSEX_MAX];
    if (len + 6 > SYSEX_MAX) return;
    memcpy(buf, SYSEX_ID, 4);
    buf[4] = cmd;
    for (int i = 0; i < len; i++) buf[5 + i] = payload[i] & 0x7F;
    buf[5 + len] = 0xF7;
    hal.midiOut(buf, len + 6);
}

void Engine::reply(uint8_t cmd, uint8_t status) {
    sendSysex(cmd | REPLY, &status, 1);
}

// ------------------------------------------------------------------ MIDI in (USB and BLE-MIDI)

void Engine::midiReset(Port port) {
#ifdef JAMBO_FACTORY_005
    if (tracePort == port) tracePort = PORTS;
    if (port == PORT_BLE_CFG) { diagPad = 127; ledDirty = true; }
#endif
    Parser &q = parser[port];
    q.runStatus = q.dataCount = 0;
    q.sysexLen = -1;
    if (projectPort != port) return;
    projectPort = PORTS;
#ifdef JAMBO_FACTORY_005
    eqPads = false;
#endif
    projectContext = 127;
    channelSelection = 0;
    tracks = stepCount = muted = steps = trackFlashes = soloTracks = 0;
    soloMode = false;
    selectedTrack = playhead = 127;
    ledDirty = true;
}

void Engine::midiIn(uint8_t b, Port port) {
    Parser &q = parser[port];
    bool thruPort = port != PORT_BLE_CFG;           // the settings service is not MIDI
    if (b >= 0xF8) {                                // real time: clock and transport to MIDI OUT
        bool clock = b == 0xF8 || (b >= 0xFA && b <= 0xFC);
        if (thruPort && (((dev.thru == THRU_CLOCK || dev.thru == THRU_CLOCK_ONLY) && clock) ||
                         (dev.thru == THRU_ALL && b != 0xFE))) hal.dinOut(&b, 1);
        return;
    }
    if (b == 0xF0) {
        q.sysexLen = 0;
        q.sysex[q.sysexLen++] = b;
        q.runStatus = 0;
        return;
    }
    if (b == 0xF7) {
        if (q.sysexLen > 0 && q.sysexLen < SYSEX_MAX) {
            q.sysex[q.sysexLen++] = b;
            if (q.sysexLen >= 5 && memcmp(q.sysex, SYSEX_ID, 4) == 0) handleSysex(q.sysex, q.sysexLen, port);
            else if (thruPort && dev.thru == THRU_ALL) hal.dinOut(q.sysex, q.sysexLen);
        }
        q.sysexLen = -1;
        return;
    }
    if (b & 0x80) {
        q.sysexLen = -1;
        q.runStatus = b < 0xF0 ? b : 0;
        q.dataCount = 0;
        return;
    }
    if (q.sysexLen >= 0) {
        if (q.sysexLen < SYSEX_MAX - 1) q.sysex[q.sysexLen++] = b;
        else q.sysexLen = SYSEX_MAX;                // too long: dropped at F7
        return;
    }
    if (!q.runStatus) return;
    q.data[q.dataCount++] = b;
    uint8_t type = q.runStatus & 0xF0;
    int need = (type == 0xC0 || type == 0xD0) ? 1 : 2;
    if (q.dataCount >= need) {
        if (thruPort && dev.thru == THRU_ALL) {
            uint8_t m[3] = {q.runStatus, q.data[0], q.data[1]};
            hal.dinOut(m, need + 1);
        }
        handleShort(q.runStatus, q.data[0], need == 2 ? q.data[1] : 0);
        q.dataCount = 0;
    }
}

void Engine::handleShort(uint8_t status, uint8_t d1, uint8_t d2) {
    uint8_t type = status & 0xF0, ch = status & 0x0F;
    uint8_t msgType;
    uint8_t value = d2;
    if (type == 0x90) msgType = MSG_NOTE;
    else if (type == 0x80) { msgType = MSG_NOTE; value = 0; }
    else if (type == 0xB0) msgType = MSG_CC;
    else return;
    const Profile &p = prof[dev.active];
    for (int c = 0; c < CTL_KNOB0; c++) {
        if (c < CTL_BUTTON0 && p.layer[c / PADS].type != LAYER_CUSTOM) continue;
        const Control &x = p.ctl[c];
        if (x.type == msgType && x.channel == ch && x.number == d1) {
            hostVal[c] = value;
            if (x.mode == MODE_TOGGLE) toggled[c] = value != 0;
            ledDirty = true;
        }
    }
    if (msgType != MSG_CC) return;
    for (int k = 0; k < KNOBS; k++) {
        const Control &x = p.ctl[CTL_KNOB0 + k];
        if (x.type == MSG_CC && x.mode == KNOB_ABS && x.channel == ch && x.number == d1) {
            int lo = x.a < x.b ? x.a : x.b, hi = x.a < x.b ? x.b : x.a;
            knobVal[k] = (uint8_t)clampInt(value, lo, hi);
        }
    }
}

// Decode the three project masks with one routine to fit the factory OTA slot.
__attribute__((noinline)) static uint16_t projectMask(const uint8_t *data) {
    return data[0] | data[1] << 7 | data[2] << 14;
}

void Engine::handleSysex(const uint8_t *m, int len, Port port) {
    if (len < 6 || memcmp(m, SYSEX_ID, 4) != 0) return;
    uint8_t cmd = m[4];
    const uint8_t *pl = m + 5;
    int n = len - 6;
    switch (cmd) {
        case CMD_HELLO: {
            uint8_t r[] = {ST_OK, FW_MAJOR, FW_MINOR, FW_PATCH, FORMAT_VERSION, dev.side, dev.active, PROFILES,
                           dev.thru, dev.controlsOut, (uint8_t)curLayer, dev.ble
#ifdef JAMBO_FACTORY_005
                           , (uint8_t)dev.sideAssigned
#endif
            };
            // JAMbo needs the first ten fields. This reply fits a default BLE MIDI packet.
            sendSysex(CMD_HELLO | REPLY, r, port == PORT_BLE_MIDI ? 10 : sizeof r);
            break;
        }
        case CMD_GET_PROFILE: {
            if (n < 1 || pl[0] >= PROFILES) { reply(cmd, ST_BAD_ARGS); break; }
            static uint8_t raw[PROFILE_BYTES];
            static uint8_t r[2 + PROFILE_BYTES + PROFILE_BYTES / 7 + 2];
            serializeProfile(prof[pl[0]], raw);
            r[0] = ST_OK;
            r[1] = pl[0];
            size_t k = pack7(raw, PROFILE_BYTES, r + 2);
            sendSysex(CMD_GET_PROFILE | REPLY, r, (int)k + 2);
            break;
        }
        case CMD_SET_PROFILE: {
            if (n < 1 || pl[0] >= PROFILES || (size_t)(n - 1) != packedSize(PROFILE_BYTES)) { reply(cmd, ST_BAD_ARGS); break; }
            static uint8_t raw[PROFILE_BYTES + 8];
            static Profile t;
            if (unpack7(pl + 1, n - 1, raw) != PROFILE_BYTES || !deserializeProfile(raw, t)) { reply(cmd, ST_BAD_ARGS); break; }
            int i = pl[0];
            profileDirty[i] = true;
            if (i == dev.active) {
                prepareProfileChange(&t);
                const Profile &old = prof[i];
                bool keysChanged = memcmp(&old.keys, &t.keys, sizeof t.keys) != 0;
                prof[i] = t;
                buildVelocityLut(t.sens, lut);
                if (t.layer[baseLayer].type == LAYER_OFF) baseLayer = t.startLayer;
                applyMode();
                if (keysChanged) {
                    hostScale = false;
                    applyKeys();
                }
                ledDirty = true;
            } else prof[i] = t;
            uint8_t r[2] = {ST_OK, (uint8_t)i};
            sendSysex(cmd | REPLY, r, 2);
            break;
        }
        case CMD_SAVE: {
            bool ok = saveDevice();
            for (int i = 0; i < PROFILES; i++) if (profileDirty[i]) ok = saveProfile(i) && ok;
            reply(cmd, ok ? ST_OK : ST_STORE_ERROR);
            break;
        }
        case CMD_SELECT: {
            if (n < 1 || pl[0] >= PROFILES) { reply(cmd, ST_BAD_ARGS); break; }
            prepareProfileChange();
            dev.active = pl[0];
            applyActive();
            bool ok = saveDevice();
            uint8_t r[2] = {(uint8_t)(ok ? ST_OK : ST_STORE_ERROR), dev.active};
            sendSysex(cmd | REPLY, r, 2);
            break;
        }
        case CMD_SET_SIDE: {
            if (n < 1 || pl[0] > SIDE_LEFT) { reply(cmd, ST_BAD_ARGS); break; }
            uint8_t oldSide = dev.side;
            bool oldAssigned = dev.sideAssigned;
            if (oldSide != pl[0]) prepareProfileChange();
            dev.side = pl[0];
            dev.sideAssigned = true;
            ledDirty = true;
            bool ok = saveDevice();
            if (!ok) {
                dev.side = oldSide;
                dev.sideAssigned = oldAssigned;
            }
            else {
                if (oldSide != dev.side) {
                    if (!oldAssigned) {
                        for (int i = 0; i < PROFILES; ++i)
                            if (!(storedProfiles & (1u << i)) && !profileDirty[i])
                                defaultProfile(prof[i], (Side)dev.side);
                    }
                    applyActive();
                }
#ifdef JAMBO_FACTORY_005
                hal.setSide((Side)dev.side);
#endif
            }
            uint8_t r[2] = {(uint8_t)(ok ? ST_OK : ST_STORE_ERROR), dev.side};
            sendSysex(cmd | REPLY, r, 2);
            break;
        }
        case CMD_MONITOR:
            if (n < 1) { reply(cmd, ST_BAD_ARGS); break; }
            monitor = pl[0] != 0;
            reply(cmd, ST_OK);
            break;
        case CMD_SET_RGB:
#ifdef JAMBO_FACTORY_005
            if (n != 5) break;
            if (pl[0] == 126) {
                tracePort = pl[4] ? port : PORTS;
                traceUntil = clockMs + 60000;
                traceMidi[0] = 0;
                break;
            }
            diagPad = pl[0] <= PADS + 7 ? pl[0] : 127;
            diagColor = paletteRgb(pl[4], 127);
            forcePadFrame = true;
            diagUntil = clockMs + 12000;
#else
            if (n < 4) break;
            if (pl[0] == 127) {
                memset(rgbOverrideOn, 0, sizeof rgbOverrideOn);
            } else if (pl[0] < PADS) {
                rgbOverride[pl[0]] = (uint32_t)(pl[1] << 1 | pl[1] >> 6) << 16 | (uint32_t)(pl[2] << 1 | pl[2] >> 6) << 8 |
                                     (uint32_t)(pl[3] << 1 | pl[3] >> 6);
                rgbOverrideOn[pl[0]] = true;
            }
#endif
            ledDirty = true;
            break;
        case CMD_BOOTLOADER:
            reply(cmd, ST_OK);
            hal.enterBootloader();
            break;
        case CMD_FACTORY_RESET: {
            prepareProfileChange();
            bool ok = true;
            for (int i = 0; i < PROFILES; i++) {
                defaultProfile(prof[i], (Side)dev.side);
                ok = saveProfile(i) && ok;
            }
            dev.active = 0;
            ok = saveDevice() && ok;
            applyActive();
            reply(cmd, ok ? ST_OK : ST_STORE_ERROR);
            break;
        }
        case CMD_IDENTIFY:
            if (n < 1) { reply(cmd, ST_BAD_ARGS); break; }
            identify = pl[0] != 0;
            reply(cmd, ST_OK);
            break;
        case CMD_PROJECT:
            if (port == PORT_BLE_CFG || (n != 10 && n != 11 && n != 14) ||
                pl[0] > 16 || pl[6] > 16 || (pl[4] | pl[9]) > 3) break;
            projectContext = n == 10 ? 127 : pl[10];
            trackFlashes = n == 14 ? projectMask(pl + 11) : 0;
            // The top five bits of the flash word are outside its 16-bit mask.
            if (n == 14 && pl[13] >= 64) channelSelection = pl[13] >> 2;
            else channelSelection &= 15;
            tracks = pl[0];
            selectedTrack = pl[1];
            muted = projectMask(pl + 2);
            playhead = pl[5];
            stepCount = pl[6];
            steps = projectMask(pl + 7);
            projectPort = port;
#ifdef JAMBO_FACTORY_005
            if (tracePort != PORTS) sendSysex(EV_TRACE, pl, n);
#endif
            ledDirty = true;
            break;
#ifdef JAMBO_FACTORY_005
        case CMD_EQ_PADS:
            if (dev.side != SIDE_RIGHT || port == PORT_BLE_CFG) break;
            if (n == 1 && pl[0] == 127) {
                eqPads = false;
                ledDirty = true;
            } else if (n == 8) {
                bool valid = true;
                for (int i = 0; i < 8; ++i) if (pl[i] > 2) valid = false;
                if (valid) {
                    for (int i = 0; i < 8; ++i) eqColors[i] = pl[i];
                    eqPads = true;
                    ledDirty = true;
                }
            }
            break;
        case CMD_BT_SHORTCUT:
            if (n == 1 && port != PORT_BLE_CFG) factory005::setShortcut(pl[0]);
            break;
#endif
        case CMD_SOLO: {
            if (port != projectPort || port == PORT_BLE_CFG || n != 4 || pl[0] > 1 || pl[3] > 3) break;
            const bool enabled = pl[0] != 0;
            const bool changed = soloMode != enabled;
            soloMode = enabled;
            soloTracks = projectMask(pl + 1);
            if (changed) sendMuteMode();
            ledDirty = true;
            break;
        }
        case CMD_SET_SCALE:
            // from the app, no reply (it may be sent to every port): root, mask bits 0-6, bits 7-11, octave (127 = keep)
            if (n < 3) break;
            hostScale = true;
            hostRoot = pl[0] % 12;
            hostMask = (uint16_t)((pl[1] & 0x7F) | (pl[2] & 0x1F) << 7);
            if (n >= 4 && pl[3] <= 7) hostOctave = pl[3];
            if (prof[dev.active].keys.followHost) {
                if (hostRoot != keyRoot || hostMask != keyMask || hostOctave != keyOctave) releaseKeys();
                applyKeys();
            }
            break;
        case CMD_SET_MIDI_OUT: {
            if (n < 2 || pl[0] > THRU_CLOCK_ONLY) { reply(cmd, ST_BAD_ARGS); break; }
            dev.thru = pl[0];
            dev.controlsOut = pl[1] ? 1 : 0;
            reply(cmd, saveDevice() ? ST_OK : ST_STORE_ERROR);
            break;
        }
        case CMD_SET_BLUETOOTH:
            if (n < 1) { reply(cmd, ST_BAD_ARGS); break; }
            reply(cmd, ST_OK);                      // first: switching off drops a Bluetooth connection
            setBluetooth(pl[0] != 0);
            break;
        case CMD_DIN_OUT: {                         // no reply (sent in time with playing)
            if (dev.thru == THRU_CLOCK_ONLY) break;
            // JAMbo sends each note in its own packet. In this mode, require a
            // single status MSB and two data bytes before unpacking.
            if (dev.thru == THRU_NOTES && (n != 4 || pl[0] != 1 || (pl[1] & 0x60))) break;
            static uint8_t raw[SYSEX_MAX];
            size_t k = unpack7(pl, (size_t)n, raw);
            if (k) hal.dinOut(raw, (int)k);
            break;
        }
        case CMD_SET_LAYER: {
            if (n < 1 || pl[0] >= LAYERS || prof[dev.active].layer[pl[0]].type == LAYER_OFF) { reply(cmd, ST_BAD_ARGS); break; }
            setLayer(pl[0]);
            reply(cmd, ST_OK);
            break;
        }
        default:
            break;
    }
}

// ------------------------------------------------------------------ lights and time

void Engine::tick(uint32_t nowMs) {
#ifdef JAMBO_FACTORY_005
    clockMs = nowMs;
    if (tracePort != PORTS && int32_t(nowMs - traceUntil) >= 0) tracePort = PORTS;
    if (diagPad != 127 && int32_t(nowMs - diagUntil) >= 0) { diagPad = 127; ledDirty = true; }
#endif
    if (monitor && nowMs - monitorAt >= MONITOR_MS) {
        monitorAt = nowMs;
        uint8_t ev[PADS * 2];
        for (int p = 0; p < PADS; p++) {
            ev[p * 2] = padRaw[p] & 0x7F;
            ev[p * 2 + 1] = (uint8_t)(padRaw[p] >> 7);
        }
        sendSysex(EV_PRESSURE, ev, PADS * 2);
    }
    if (ledDirty) updateLeds();
}

uint32_t Engine::specialColor(int slot) const {
    if (projectPort == PORTS) return 0;
    if (padMode == ACT_SEQ) {
        if (slot >= stepCount) return 0;
#ifdef JAMBO_FACTORY_005
        // Reserve room for one brighter playhead in the worst case of 15 white pads.
        if (slot == playhead) return 0x785A00;
        return (steps & (1u << slot)) ? 0x404040 : 0x020202;
#else
        if (slot == playhead) return paletteRgb(5, 127);
        return paletteRgb(1, (steps & (1u << slot)) ? 127 : 4);
#endif
    }
    if (slot >= tracks) return 0;
    const unsigned bit = 1u << slot;
    if (padMode == ACT_MUTE) {
        if (soloMode) return (soloTracks & bit) ? 0x604000 : 0x100900;
        return (muted & bit) ? 0xFF0000 : 0x180000;
    }
    // One yellow plus 15 white flashes still fits the board's all-white budget.
    const bool flash = trackFlashes & bit;
    if (slot == selectedTrack && channelSelection <= 16) return flash ? 0xFFFF30 : 0xFFC000;
    return flash ? 0x363636 : 0x181818;
}

uint32_t Engine::padColor(int pad) {
#ifdef JAMBO_FACTORY_005
    if (diagPad != 127) {
        const int slot = gridSlot(pad);
        const int target = diagPad > PADS ? PADS + 1 + (slot >> 2) + (slot & 3) : slot;
        return diagPad == PADS || diagPad == target ? diagColor : 0;
    }
#endif
    const Profile &p = prof[dev.active];
    bool pressed = !menuPad[pad] && (padState[pad] == PAD_ATTACK ||
        (padState[pad] == PAD_HELD && pressCtl[pad] != PRESS_NONE));
    if (menu) {
        int slot = menuSlot(pad);
        return slot < 0 ? 0 : paletteRgb(slot == dev.active ? 1 : 11, slot == dev.active ? 127 : 24);
    }
#ifdef JAMBO_FACTORY_005
    const int band = gridSlot(pad);
    if (eqPads && dev.side == SIDE_RIGHT && band < 8) {
        return eqColors[band] == 2 ? 0xFFC000 : eqColors[band] == 1 ? 0xFFFFFF : 0x181818;
    }
#endif
    if (scalePick >= 0) {
        int k = rootSlot(pad);
        if (k < 0 || k >= SCALE_COUNT) return 0;
        return paletteRgb(SCALE_MASKS[k] == keyMask ? 5 : 1, 127);
    }
    if (rootPick >= 0) {
        int k = rootSlot(pad);
        if (k < 0) return 0;
        return paletteRgb(k == keyRoot ? 5 : 1, 127);
    }
    if (padMode >= ACT_SEQ) return specialColor(gridSlot(pad));
    if (padMode == ACT_KEYS || p.layer[curLayer].type == LAYER_KEYS) {
        const Layer &l = keyboardLayer();
        int row, col, kind;
        padPosition((Side)dev.side, pad, row, col);
        int note = keysNote(l, keyRoot, keyMask, keyOctave, row, col, kind, padMode == ACT_KEYS);
        if (note < 0) return 0;
        return paletteRgb(pressed || kind == 2 ? 5 : 1, pressed || kind ? 127 : DIM_LED);
    }
    int ctl = curLayer * PADS + pad;
    const Control &x = p.ctl[ctl];
    uint8_t value = hostVal[ctl];
    if (pressed && (x.mode != MODE_TOGGLE || toggled[ctl])) return paletteRgb(x.b, 127);
#ifndef JAMBO_FACTORY_005
    if (rgbOverrideOn[pad]) return (x.c & 15) ? rgbOverride[pad] : 0;
#endif
    if (value > 0) return paletteRgb(x.c, value);
    if (toggled[ctl]) return paletteRgb(x.b, 64);
    return paletteRgb(x.a, 32);
}

void Engine::updateLeds() {
    ledDirty = false;
    const Profile &p = prof[dev.active];
    for (int pad = 0; pad < PADS; pad++) hal.padRgb(pad, padColor(pad));
#ifdef JAMBO_FACTORY_005
    hal.padShow(forcePadFrame);
    forcePadFrame = false;
#else
    hal.padShow(false);
#endif
    for (int b = 0; b < BUTTONS; b++) {
        int ctl = CTL_BUTTON0 + b;
        const Control &x = p.ctl[ctl];
        bool on;
        if (x.type == MSG_ACTION) {
            switch (x.number) {
                case ACT_LAYER: case ACT_ROOT: case ACT_SCALE: case ACT_KEYS:
                case ACT_SEQ: case ACT_MUTE: case ACT_TRACKS:
                    on = modeDepth && modeButtons[modeDepth - 1] == b; break;
                case ACT_MIX: case ACT_MASTER:
                    on = x.mode == MODE_MOMENTARY ? btnDown[b] :
                        x.mode == MODE_TOGGLE && channelSelection < 16 ? toggled[ctl] :
                        (channelSelection & 15) == x.number;
                    break;
                case ACT_PROFILE: on = x.a == dev.active; break;
                case ACT_BLUETOOTH: on = dev.ble; break;
                default: on = btnDown[b]; break;    // ROOT, SCALE, OCTAVE: while held
            }
        }
        else if (btnDown[b] && (x.mode != MODE_TOGGLE || toggled[ctl]))
            on = !(x.d & 4);
        else if (hostVal[ctl] > 0)
            on = !(x.d & 8);
        else if (toggled[ctl])
            on = !(x.d & 4);
        else on = x.d & 2;
        hal.buttonLed(b, on);
    }
}

}  // namespace jp
