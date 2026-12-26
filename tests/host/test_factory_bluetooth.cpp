#include "../../firmware/factory005/bt_button.h"
#include "../../firmware/JamboPad/jp_engine.h"
#include <cassert>
#include <cstring>
#include <vector>

struct PanelHal : jp::Hal {
    bool radio = false;
    uint8_t stored[jp::DEVICE_BYTES];
    std::vector<uint8_t> message;

    void midiOut(const uint8_t *data, int length) override { message.assign(data, data + length); }
    void dinOut(const uint8_t *, int) override {}
    void padRgb(int, uint32_t) override {}
    void padShow(bool) override {}
    void buttonLed(int, bool) override {}
    int storeRead(int key, void *data, int length) override {
        if (key != jp::STORE_DEVICE || length != jp::DEVICE_BYTES) return -1;
        std::memcpy(data, stored, length);
        return length;
    }
    int storeWrite(int, const void *, int length) override { return length; }
    void setBluetooth(bool on) override { radio = on; }
    uint8_t ledIndex(int pad) const override { return uint8_t(pad); }
    void setSide(jp::Side) override {}
    void enterBootloader() override {}
};

namespace {
// Fake the SDK boundary. The real SDK permutes the requested button mask once.
uint16_t panelLights;
uint32_t padLights[jp::PADS];
uint8_t panelDevice[jp::DEVICE_BYTES], panelProfile[jp::PROFILE_BYTES];
uint8_t radio, brightness;
bool physicalBluetooth, allowProfileWrite;
unsigned peerSwitches;
unsigned forcedFrames;
std::vector<uint8_t> panelMidi, previousMidi;
}

extern "C" {
void jp_start(uint32_t);
void jp_init_identity();
const char *jp_device_name();
void jp_tick(uint32_t);
void jp_pad(int, uint16_t, uint32_t);
void jp_input(int, const uint8_t *, unsigned);
void jp_buttons(uint16_t, uint32_t);
void jp_knob(int, int);
void jp_send_midi(const uint8_t *bytes, int count) {
    previousMidi = panelMidi;
    panelMidi.assign(bytes, bytes + count);
}
unsigned smcpad_hw_trs_write(const uint8_t *, unsigned count) { return count; }
extern const uint8_t smcpad_rgb_chain_pos[16] = {11, 4, 2, 7, 10, 14, 6, 9, 0, 5, 15, 1, 13, 12, 8, 3};
void smcpad_hw_rgb_set(uint8_t index, unsigned rgb) { padLights[index] = rgb; }
void smcpad_hw_rgb_brightness(uint8_t value) { brightness = value; }
void smcpad_hw_rgb_refresh() { ++forcedFrames; }
uint8_t smcpad_hw_rgb_show() { return 1; }
void smcpad_hw_button_leds(uint16_t lights) { panelLights = lights; }
void smcpad_hw_km_frame(uint8_t *frame) {
    std::memset(frame, 0xff, 16);
    if (physicalBluetooth) frame[factory005::BluetoothMatrixStep] &= ~(1u << 1);
}
int syscfg_read(uint16_t key, void *data, uint16_t count) {
    if (key == jp::STORE_DEVICE && count == sizeof(panelDevice)) std::memcpy(data, panelDevice, count);
    else if (key == jp::STORE_DEVICE + 1 && count == sizeof(panelProfile)) std::memcpy(data, panelProfile, count);
    else return -1;
    return count;
}
int syscfg_write(uint16_t key, void *data, uint16_t count) {
    assert(allowProfileWrite && key == jp::STORE_DEVICE + 1 && count == sizeof(panelProfile));
    std::memcpy(panelProfile, data, count);
    return count;
}
int ble_smcpad_set_enabled(uint8_t enabled) { radio = enabled; return 0; }
void ble_smcpad_switch_peer() { ++peerSwitches; }
uint8_t ble_smcpad_handoff_pending() { return 0; }
uint8_t ble_smcpad_enabled() { return radio; }
uint32_t ble_smcpad_connected() { return 1; }
}

static void checkPhysicalLights(jp::Side side, uint8_t mode, uint8_t type) {
    jp::Device device;
    jp::defaultDevice(device);
    device.side = side;
    jp::serializeDevice(device, panelDevice);
    jp_init_identity();
    assert(std::strcmp(jp_device_name(), side == jp::SIDE_LEFT ? "JAMboPAD LEFT" : "JAMboPAD RIGHT") == 0);
    jp::Profile profile;
    jp::defaultProfile(profile, side);
    profile.startLayer = 0;
    profile.layer[0].type = jp::LAYER_CUSTOM;
    profile.ledMode = jp::LED_LOCAL;
    profile.sens.atMode = jp::AT_OFF;
    for (int pad = 0; pad < jp::PADS; ++pad)
        profile.ctl[pad] = {type, 3, 72, mode, 0, 5, 0, 0};
    for (int button = 0; button < jp::BUTTONS; ++button)
        profile.ctl[jp::CTL_BUTTON0 + button] = {type, 3, 72, mode, 0, 0, 0, 0};
    jp::serializeProfile(profile, panelProfile);

    jp_start(0);
    jp_buttons(0, 0);
    constexpr uint16_t bluetooth = 1u << factory005::BluetoothButton;
    assert(panelLights == bluetooth);
    uint32_t now = 1;
    auto checkMidi = [type](bool on) {
        const uint8_t status = type == jp::MSG_CC ? 0xb3 : (on ? 0x93 : 0x83);
        assert(panelMidi.size() == 3 && panelMidi[0] == status && panelMidi[1] == 72);
        assert((panelMidi[2] > 0) == on);
    };
    for (int slot = 0; slot < jp::BUTTONS; ++slot) {
        const int button = jp::buttonAt(side, slot);
        assert(button == (side == jp::SIDE_LEFT ? jp::BUTTONS - 1 - slot : slot));
        const uint16_t bit = 1u << button;
        panelMidi.clear();
        jp_buttons(bit, ++now);
        jp_tick(now);
        if (bit == bluetooth) {
            if (side == jp::SIDE_LEFT)
                assert(panelMidi.size() == 7 && panelMidi[4] == jp::EV_BT_SHORTCUT && panelMidi[5] == 1);
            else
                assert(panelMidi.empty());
            assert(panelLights == bluetooth);
            jp_buttons(0, ++now);
            jp_tick(now);
            continue;
        }
        now += 120;
        jp_buttons(bit, now);
        jp_tick(now);
        checkMidi(true);
        assert(panelLights == (bluetooth | bit));
        panelMidi.clear();
        jp_buttons(0, ++now);
        jp_tick(now);
        if (mode == jp::MODE_TOGGLE) {
            assert(panelMidi.empty() && panelLights == (bluetooth | bit));
            jp_buttons(bit, ++now);
            now += 120;
            jp_buttons(bit, now);
            jp_tick(now);
            checkMidi(false);
            assert(panelLights == bluetooth);
            jp_buttons(0, ++now);
            jp_tick(now);
        } else {
            checkMidi(false);
            assert(panelLights == bluetooth);
        }
    }
    for (int row = 0; row < 4; ++row) {
        for (int col = 0; col < 4; ++col) {
            const int pad = jp::padAt(side, row, col);
            int r, c;
            jp::padPosition(side, pad, r, c);
            assert(r == row && c == col);
            auto hit = [&] {
                jp_pad(pad, 900, ++now);
                now += 25;
                jp_pad(pad, 900, now);
                jp_tick(now);
            };
            auto release = [&] { jp_pad(pad, 0, ++now); jp_tick(now); };
            auto onlyPad = [&](bool on) {
                for (int i = 0; i < jp::PADS; ++i) assert((padLights[i] != 0) == (on && i == pad));
            };
            hit();
            checkMidi(true);
            onlyPad(true);
            panelMidi.clear();
            release();
            if (mode == jp::MODE_TOGGLE) {
                assert(panelMidi.empty());
                onlyPad(true);
                hit();
                checkMidi(false);
                onlyPad(false);
                release();
            } else {
                checkMidi(false);
                onlyPad(false);
            }
        }
    }
}

static void checkBluetoothShortcuts() {
    constexpr uint16_t bluetooth = 1u << factory005::BluetoothButton;
    constexpr uint16_t padBank = 1u << 1;
    constexpr uint16_t knobBank = 1u << 2;
    const auto setMode = [](uint8_t value) {
        const uint8_t bytes[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_BT_SHORTCUT, value, 0xf7};
        jp_input(jp::Engine::PORT_BLE_MIDI, bytes, sizeof bytes);
    };
    const auto checkShortcut = [](uint8_t value) {
        assert(panelMidi == (std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_BT_SHORTCUT, value, 0xf7}));
    };
    jp::Device device;
    jp::defaultDevice(device);
    jp::serializeDevice(device, panelDevice);
    jp_init_identity();
    jp::Profile profile;
    jp::defaultProfile(profile, jp::SIDE_RIGHT);
    constexpr uint16_t undo = 1u << 5;
    profile.ctl[jp::CTL_BUTTON0 + 5] = {jp::MSG_CC, 3, 54, jp::MODE_MOMENTARY, 0, 0, 0, 0};
    jp::serializeProfile(profile, panelProfile);

    jp_start(0);
    jp_buttons(undo, 1);
    assert(panelMidi == (std::vector<uint8_t>{0xb3, 54, 127}));
    jp_buttons(0, 2);
    assert(panelMidi == (std::vector<uint8_t>{0xb3, 54, 0}));
    setMode(1);
    physicalBluetooth = true;
    jp_buttons(bluetooth, 20);
    jp_knob(1, 3);
    checkShortcut(67);
    panelMidi.clear();
    jp_buttons(bluetooth | undo, 21);
    jp_buttons(undo, 22);
    jp_buttons(bluetooth | undo, 23);
    jp_buttons(bluetooth, 24);
    assert(panelMidi.empty()); // Unassigned BT chord does not leak the button.
    jp_buttons(bluetooth | knobBank, 25);
    checkShortcut(3);
    panelMidi.clear();
    jp_buttons(bluetooth | knobBank, 26);
    jp_buttons(bluetooth, 27);
    assert(panelMidi.empty());
    jp_knob(1, -3);
    checkShortcut(61);
    jp_buttons(bluetooth | padBank, 40);
    checkShortcut(2);
    panelMidi.clear();
    jp_buttons(bluetooth | padBank, 60);
    jp_buttons(bluetooth, 80);
    assert(panelMidi.empty());
    for (unsigned now = 100; now <= 3200; now += 20) jp_buttons(bluetooth, now);
    assert(peerSwitches == 0 && radio);
    physicalBluetooth = false;
    for (unsigned now = 3220; now <= 3280; now += 20) jp_buttons(0, now);
    assert(peerSwitches == 0 && radio);
    jp_knob(1, 1);
    assert(panelMidi.size() == 3 && panelMidi[0] == 0xb1 && panelMidi[1] == 15);

    // JAMbo forwards the left Bluetooth hold, so the right button can consume
    // its local action without the right Bluetooth key being held.
    setMode(2);
    jp_buttons(padBank, 3300);
    checkShortcut(2);
    jp_buttons(0, 3320);
    jp_knob(1, 2);
    checkShortcut(66);
    panelMidi.clear();
    jp_buttons(undo, 3321);
    jp_buttons(0, 3322);
    jp_buttons(knobBank, 3323);
    jp_buttons(knobBank, 3443);
    jp_buttons(0, 3444);
    assert(panelMidi.empty());
    setMode(1);
    panelMidi.clear();
    jp_buttons(padBank, 3450);
    assert(panelMidi.empty());
    setMode(2);
    jp_buttons(padBank, 3460);
    checkShortcut(2);
    panelMidi.clear();
    jp_buttons(padBank, 3500);
    jp_buttons(0, 3520);
    assert(panelMidi.empty());
    setMode(1);
    jp_buttons(padBank, 3540);
    jp_buttons(padBank, 3660);
    assert(panelMidi == (std::vector<uint8_t>{0x92, 1, 127}));
    jp_buttons(0, 3680);
    assert(panelMidi == (std::vector<uint8_t>{0x82, 1, 0}));

    // Both special shortcuts win over button mode switching.
    profile.ctl[jp::CTL_BUTTON0 + 1].d |= jp::ALLOW_MODE_SWITCH;
    profile.ctl[jp::CTL_BUTTON0 + 2].d |= jp::ALLOW_MODE_SWITCH;
    profile.ctl[jp::CTL_BUTTON0 + 3] = {jp::MSG_ACTION, 0, jp::ACT_KEYS, jp::MODE_MOMENTARY, 0, 0, 0, jp::ALLOW_MODE_SWITCH};
    profile.ctl[jp::CTL_BUTTON0 + 4] = {jp::MSG_CC, 3, 44, jp::MODE_MOMENTARY, 0, 0, 0, jp::ALLOW_MODE_SWITCH};
    jp::serializeProfile(profile, panelProfile);
    jp_start(0);
    constexpr uint16_t keys = 1u << 3, cc = 1u << 4;
    // Bank first, then Bluetooth. Releasing Bluetooth before either bank
    // must not dispatch a normal bank press or release.
    panelMidi.clear();
    jp_buttons(knobBank, 1);
    assert(panelMidi.empty());
    physicalBluetooth = true;
    jp_buttons(bluetooth | knobBank, 20);
    checkShortcut(3);
    jp_buttons(bluetooth | knobBank | padBank, 21);
    checkShortcut(2);
    physicalBluetooth = false;
    panelMidi.clear();
    jp_buttons(knobBank | padBank, 22);
    jp_buttons(0, 23);
    assert(panelMidi.empty());
    jp_buttons(knobBank, 24);
    assert(panelMidi.empty());
    jp_buttons(0, 25);
    assert(previousMidi == (std::vector<uint8_t>{0x92, 2, 127}));
    assert(panelMidi == (std::vector<uint8_t>{0x82, 2, 0}));
    panelMidi.clear();

    physicalBluetooth = true;
    allowProfileWrite = true;
    jp_buttons(bluetooth | keys, 24);
    const auto modeEvent = [](uint8_t button, uint8_t mode) {
        return std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_BUTTON_MODE, 0, button, mode, 0xf7};
    };
    assert(panelMidi == modeEvent(3, jp::MODE_SWITCH));
    jp_buttons(bluetooth | cc, 26);
    assert(panelMidi == modeEvent(4, jp::MODE_TOGGLE));
    jp_buttons(bluetooth, 28);
    allowProfileWrite = false;
    assert(jp::deserializeProfile(panelProfile, profile));
    assert(profile.ctl[jp::CTL_BUTTON0 + 3].mode == jp::MODE_SWITCH);
    assert(profile.ctl[jp::CTL_BUTTON0 + 4].mode == jp::MODE_TOGGLE);
    assert(profile.ctl[jp::CTL_BUTTON0 + 3].d & jp::ALLOW_MODE_SWITCH);
    // Restart the engine to prove the active profile was written.
    physicalBluetooth = false;
    jp_start(60);
    jp_buttons(keys, 80);
    jp_buttons(0, 100);
    jp_pad(0, 900, 120);
    jp_pad(0, 900, 150);
    assert(previousMidi == (std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_KEY_NOTE, 2, 48, 0xf7}));
    assert(panelMidi[0] == 0x92 && panelMidi[1] == 48);
    jp_pad(0, 0, 170);
    assert(previousMidi == (std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_KEY_NOTE, 2, 48, 0xf7}));
    assert(panelMidi == (std::vector<uint8_t>{0x82, 48, 0}));

    device.side = jp::SIDE_LEFT;
    jp::serializeDevice(device, panelDevice);
    jp_init_identity();
    jp_start(0);
    physicalBluetooth = true;
    jp_buttons(bluetooth, 20);
    checkShortcut(1);
    jp_buttons(bluetooth | knobBank, 21);
    checkShortcut(4);
    jp_buttons(bluetooth, 22);
    jp_buttons(bluetooth | padBank, 23);
    const int minor = jp::padAt(jp::SIDE_LEFT, 3, 1);
    jp_pad(minor, 900, 23);
    jp_pad(minor, 900, 39);
    assert(panelMidi[4] == jp::EV_SCALE && panelMidi[5] == 1);
    jp_pad(minor, 0, 39);
    jp_buttons(bluetooth, 40);
    setMode(3); // the host consumed a shortcut on the right controller
    for (unsigned now = 40; now <= 3200; now += 20) jp_buttons(bluetooth, now);
    assert(peerSwitches == 0 && radio);
    physicalBluetooth = false;
    for (unsigned now = 3220; now <= 3280; now += 20) jp_buttons(0, now);
    checkShortcut(0);
    assert(peerSwitches == 0 && radio);

    // The app may receive the left release before the right gesture. An ACK
    // during the radio gesture's release debounce must still cancel the toggle.
    physicalBluetooth = true;
    for (unsigned now = 3300; now < 4300; now += 20) jp_buttons(bluetooth, now);
    physicalBluetooth = false;
    jp_buttons(0, 4300);
    setMode(3);
    jp_buttons(0, 4320);
    jp_buttons(0, 4340);
    assert(radio);

    physicalBluetooth = true;
    for (unsigned now = 4400; now < 7400; now += 20) jp_buttons(bluetooth, now);
    assert(peerSwitches == 1 && radio);
    physicalBluetooth = false;
    for (unsigned now = 7400; now <= 7460; now += 20) jp_buttons(0, now);
}

static void checkChannelActions() {
    jp::Device device;
    jp::defaultDevice(device);
    jp::serializeDevice(device, panelDevice);
    jp_init_identity();
    jp::Profile profile;
    jp::defaultProfile(profile, jp::SIDE_RIGHT);
    constexpr uint16_t mix = 1u << 3, master = 1u << 4;
    for (uint8_t mode = jp::MODE_MOMENTARY; mode <= jp::MODE_SWITCH; ++mode) {
        const uint8_t action = mode == jp::MODE_TOGGLE ? jp::ACT_MASTER : jp::ACT_MIX;
        profile.ctl[jp::CTL_BUTTON0 + 3] = {jp::MSG_ACTION, 0, action, mode, 0, 0, 0, 0};
        profile.ctl[jp::CTL_BUTTON0 + 4] = {jp::MSG_ACTION, 0, jp::ACT_MASTER, jp::MODE_SWITCH, 0, 0, 0, 0};
        profile.ctl[jp::CTL_BUTTON0 + 5] = {jp::MSG_ACTION, 0, jp::ACT_TRACKS, jp::MODE_SWITCH, 0, 0, 0, 0};
        jp::serializeProfile(profile, panelProfile);
        jp_start(0);
        const auto check = [&](uint8_t on) {
            assert(panelMidi == (std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_CHANNEL_BUTTON,
                uint8_t(action - jp::ACT_MIX), mode, on, 3, 0xf7}));
        };
        jp_buttons(mix, 1);
        jp_tick(1);
        check(1);
        assert((panelLights & (mix | master)) == mix);
        panelMidi.clear();
        jp_buttons(0, 2);
        jp_tick(2);
        assert((panelLights & (mix | master)) == (mode == jp::MODE_MOMENTARY ? 0 : mix));
        if (mode == jp::MODE_MOMENTARY) check(0);
        else {
            assert(panelMidi.empty());
            jp_buttons(1u << 3, 3);
            check(mode == jp::MODE_SWITCH);
            jp_buttons(0, 4);
        }
        const auto select = [&](uint8_t action, uint8_t track, uint16_t lights, unsigned now) {
            uint8_t project[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_PROJECT,
                2, track, 0, 0, 0, 127, 16, 0, 0, 0, 1, 0, 0, uint8_t(64 | (action << 2)), 0xf7};
            jp_input(jp::Engine::PORT_BLE_MIDI, project, sizeof project);
            jp_tick(now);
            assert((panelLights & (mix | master)) == lights);
            for (int slot = 0; slot < 2; ++slot) {
                const int pad = jp::padAt(jp::SIDE_RIGHT, 0, slot);
                assert(padLights[pad] == (action == 0 && slot == track ? 0xFFC000 : 0x181818));
            }
        };
        if (mode != jp::MODE_SWITCH) {
            jp_buttons(1u << 5, 5);
            jp_buttons(0, 6);
        }
        if (mode == jp::MODE_MOMENTARY) {
            select(0, 1, 0, 7);
            jp_buttons(mix, 8);
            select(0, 1, mix, 8);
            jp_buttons(0, 9);
            select(0, 1, 0, 9);
        } else if (mode == jp::MODE_TOGGLE) {
            select(jp::ACT_MASTER, 0, mix | master, 7);
            panelMidi.clear();
            jp_buttons(mix, 8);
            check(0);
            jp_buttons(0, 9);
            select(0, 0, 0, 10);
            // Touchscreen or another controller can move selection while this button is lit.
            select(jp::ACT_MASTER, 0, mix | master, 11);
            select(jp::ACT_MIX, 0, 0, 12);
            select(0, 1, 0, 13);
            panelMidi.clear();
            jp_buttons(mix, 14);
            check(1);
            jp_buttons(0, 15);
            select(jp::ACT_MASTER, 1, mix | master, 16);
            select(0, 0, 0, 17);
        } else {
            jp_buttons(master, 5);
            jp_buttons(0, 6);
            jp_tick(6);
            assert((panelLights & (mix | master)) == master);
            jp_buttons(mix, 7);
            jp_buttons(0, 8);
            jp_tick(8);
            assert((panelLights & (mix | master)) == mix);
            jp_buttons(1u << 5, 9);
            jp_buttons(0, 10);
            select(0, 0, 0, 11);                         // Return to the same track.
            jp_buttons(mix, 12);
            jp_buttons(0, 13);
            jp_tick(13);
            assert((panelLights & (mix | master)) == 0); // Wait for JAMbo's selection.
            select(jp::ACT_MIX, 0, mix, 14);
            select(jp::ACT_MASTER, 0, master, 15);
            select(0, 1, 0, 16);                        // Switch to another track.

        }
    }
}

static void checkMidiHello() {
    const uint8_t hello[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_HELLO, 0xf7};
    jp_input(jp::Engine::PORT_BLE_MIDI, hello, sizeof hello);
    assert(panelMidi.size() == 16 && panelMidi[4] == (jp::CMD_HELLO | jp::REPLY));
    assert(panelMidi[8] == jp::FW_PATCH && panelMidi[9] == jp::FORMAT_VERSION);
    jp_input(jp::Engine::PORT_BLE_CFG, hello, sizeof hello);
    assert(panelMidi.size() == 19 && panelMidi[4] == (jp::CMD_HELLO | jp::REPLY));
}

static void checkEqualizerPads() {
    jp::Device device;
    jp::defaultDevice(device);
    jp::serializeDevice(device, panelDevice);
    jp_init_identity();
    jp::Profile profile;
    jp::defaultProfile(profile, jp::SIDE_RIGHT);
    for (int pad = 0; pad < 8; ++pad) profile.ctl[pad].a = 5;
    jp::serializeProfile(profile, panelProfile);
    jp_start(0);
    const uint8_t eq[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_EQ_PADS, 2, 1, 0, 0, 0, 0, 0, 0, 0xf7};
    jp_input(jp::Engine::PORT_BLE_MIDI, eq, sizeof eq);
    jp_tick(1);
    const auto color = [](int band) {
        return padLights[jp::padAt(jp::SIDE_RIGHT, band / 4, band % 4)];
    };
    assert(color(0) != color(1) && color(1) > color(2) && color(2) != 0);
    assert(color(8) != 0);
    for (int k = 0; k < 8; ++k) {
        const int pad = jp::padAt(jp::SIDE_RIGHT, k / 4, k % 4);
        const unsigned now = 100 + 50 * k;
        jp_pad(pad, 900, now);
        jp_pad(pad, 900, now + 20);
        assert(panelMidi == (std::vector<uint8_t>{0xf0, 0x7d, 0x4a, 0x50, jp::EV_BT_SHORTCUT,
                                                 uint8_t(8 + k), 0xf7}));
        panelMidi.clear();
        jp_pad(pad, 0, now + 25);
        assert(panelMidi.empty());
    }
    const uint8_t masterEq[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_EQ_PADS, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0xf7};
    jp_input(jp::Engine::PORT_BLE_MIDI, masterEq, sizeof masterEq);
    jp_tick(500);
    assert(color(0) != 0);
    for (int k = 8; k < 16; ++k) {
        assert(color(k) == 0);
        const int lower = jp::padAt(jp::SIDE_RIGHT, k / 4, k % 4);
        jp_pad(lower, 900, 510);
        jp_pad(lower, 900, 530);
        jp_pad(lower, 0, 535);
        assert(panelMidi.empty());
    }
    jp_input(jp::Engine::PORT_BLE_MIDI, eq, sizeof eq);
    jp_tick(540);
    assert(color(8) != 0);
    const uint8_t off[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_EQ_PADS, 127, 0xf7};
    jp_input(jp::Engine::PORT_BLE_MIDI, off, sizeof off);
    const int top = jp::padAt(jp::SIDE_RIGHT, 0, 0);
    jp_pad(top, 900, 550);
    jp_pad(top, 900, 570);
    assert(panelMidi.size() == 3 && panelMidi[0] != 0xf0);
    jp_pad(top, 0, 590);
}

int main() {
    // The diagnostic command bypasses the active profile and host feedback.
    jp_start(0);
    const auto testLED = [](uint8_t target, uint8_t color, uint32_t now) {
        const uint8_t msg[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SET_RGB, target, 0, 0, 0, color, 0xf7};
        jp_input(jp::Engine::PORT_BLE_CFG, msg, sizeof msg);
        jp_tick(now);
    };
    testLED(16, 34, 1);
    for (unsigned rgb : padLights) assert(rgb == 0xff0000);
    testLED(4, 23, 2);
    for (int i = 0; i < jp::PADS; ++i)
        assert(padLights[i] == (i == jp::padAt(jp::SIDE_RIGHT, 1, 0) ? jp::paletteRgb(7, jp::DIM_LED) : 0));
    testLED(20, 4, 3);
    for (int row = 0; row < 4; ++row)
        for (int col = 0; col < 4; ++col)
            assert(padLights[jp::padAt(jp::SIDE_RIGHT, row, col)] ==
                (row + col == 3 ? jp::paletteRgb(4, 127) : 0));
    testLED(16, 0, 4);
    for (unsigned rgb : padLights) assert(rgb == 0);
    const auto previousForce = forcedFrames;
    testLED(16, 0, 5);
    assert(forcedFrames == previousForce + 1);
    jp_tick(12100);

    for (const jp::Side side : {jp::SIDE_RIGHT, jp::SIDE_LEFT})
        for (const uint8_t mode : {jp::MODE_MOMENTARY, jp::MODE_TOGGLE})
            for (const uint8_t type : {jp::MSG_NOTE, jp::MSG_CC})
                checkPhysicalLights(side, mode, type);

    // Send full project snapshots through the Factory engine and Board HAL.
    jp::Device device;
    jp::defaultDevice(device);
    jp::serializeDevice(device, panelDevice);
    jp::Profile profile;
    jp::defaultProfile(profile, jp::SIDE_RIGHT);
    profile.ctl[jp::CTL_BUTTON0 + 3] = {jp::MSG_ACTION, 0, jp::ACT_SEQ, jp::MODE_TOGGLE, 0, 0, 0, 0};
    jp::serializeProfile(profile, panelProfile);
    jp_start(0);
    jp_buttons(1u << 3, 1);
    jp_buttons(0, 2);
    uint8_t snapshot[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_PROJECT, 2, 0, 0, 0, 0, 0, 16, 0x7f, 0x7f, 3, 0xf7};
    const auto draw = [&](unsigned now) {
        jp_input(jp::Engine::PORT_BLE_MIDI, snapshot, sizeof snapshot);
        jp_tick(now);
        assert(brightness == 255);
        unsigned load = 0;
        for (unsigned rgb : padLights) load += (rgb >> 16) + ((rgb >> 8) & 255) + (rgb & 255);
        assert(load * 256 <= 16 * 3 * 255 * 65);
    };
    const int top = jp::padAt(jp::SIDE_RIGHT, 0, 0);
    const int next = jp::padAt(jp::SIDE_RIGHT, 0, 1);
    draw(3);
    assert(padLights[top] == 0x785a00 && padLights[next] == 0x404040);
    snapshot[6] = 1; // different track, just one active step
    snapshot[12] = 1;
    snapshot[13] = snapshot[14] = 0;
    snapshot[10] = 1; // playhead on a dim step
    draw(4);
    assert(padLights[top] == 0x404040 && padLights[next] == 0x785a00);
    snapshot[10] = 127;
    draw(5);
    assert(padLights[top] == 0x404040 && padLights[next] == 0x020202);
    snapshot[11] = 1;
    draw(6);
    assert(padLights[top] == 0x404040 && padLights[next] == 0);

    checkChannelActions();
    checkMidiHello();
    checkEqualizerPads();
    checkBluetoothShortcuts();

    factory005::BluetoothPanel panel(100);
    assert(!panel.sampleDue(119));
    assert(panel.sampleDue(120));
    assert(!panel.sampleDue(139));
    assert(panel.sampleDue(140));

    using Panel = factory005::BluetoothPanel;
    for (int i = 0; i < 10; ++i) assert(panel.sample(true) == Panel::None);
    for (int i = 0; i < 3; ++i) assert(panel.sample(false) == Panel::None);
    for (int i = 0; i < 50; ++i) assert(panel.sample(true) == Panel::None);
    for (int i = 0; i < 2; ++i) assert(panel.sample(false) == Panel::None);
    assert(panel.sample(false) == Panel::Toggle);
    for (int i = 0; i < 149; ++i) assert(panel.sample(true) == Panel::None);
    assert(panel.sample(true) == Panel::SwitchPeer);
    for (int i = 0; i < 100; ++i) assert(panel.sample(true) == Panel::None);
    for (int i = 0; i < 3; ++i) assert(panel.sample(false) == Panel::None);

    assert(panel.ledOn(true, false, 100));
    assert(panel.ledOn(true, false, 699));
    assert(!panel.ledOn(true, false, 700));
    assert(!panel.ledOn(true, false, 1299));
    assert(panel.ledOn(true, false, 1300));
    assert(panel.ledOn(true, true, 1900));
    assert(!panel.ledOn(false, true, 1900));
    assert(!panel.ledOn(true, false, 1900));
    panel.discover(2000);
    assert(panel.ledOn(true, false, 2149));
    assert(!panel.ledOn(true, false, 2150));
    assert(panel.ledOn(true, true, 2160));
    assert(panel.ledOn(true, false, 2200));
    factory005::BluetoothPanel rollover(UINT32_MAX - 400);
    assert(rollover.ledOn(true, false, 198));
    assert(!rollover.ledOn(true, false, 199));

    PanelHal hal;
    jp::Device saved;
    jp::defaultDevice(saved);
    saved.ble = 0;
    jp::serializeDevice(saved, hal.stored);
    jp::Engine engine(hal);
    engine.begin(0);
    assert(hal.radio && engine.device().ble);
    engine.buttonEvent(factory005::BluetoothButton, true, 0);
    engine.buttonEvent(factory005::BluetoothButton, false, 100);
    assert(hal.radio && hal.message.empty());
    engine.setBluetooth(false);
    assert(!hal.radio && hal.message[4] == jp::EV_BLUETOOTH && hal.message[5] == 0);
    const uint8_t enable[] = {0xF0, 0x7D, 0x4A, 0x50, jp::CMD_SET_BLUETOOTH, 1, 0xF7};
    for (const uint8_t byte : enable) engine.midiIn(byte, jp::Engine::PORT_BLE_CFG);
    assert(hal.radio && engine.device().ble && hal.message[4] == jp::EV_BLUETOOTH);
}
