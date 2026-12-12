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
    void padShow() override {}
    void buttonLed(int, bool) override {}
    int storeRead(int key, void *data, int length) override {
        if (key != jp::STORE_DEVICE || length != jp::DEVICE_BYTES) return -1;
        std::memcpy(data, stored, length);
        return length;
    }
    int storeWrite(int, const void *, int length) override { return length; }
    void setBluetooth(bool on) override { radio = on; }
    void setSide(jp::Side) override {}
    void enterBootloader() override {}
};

namespace {
// Fake the SDK boundary. The real SDK permutes the requested button mask once.
uint16_t panelLights;
uint32_t padLights[jp::PADS];
uint8_t panelDevice[jp::DEVICE_BYTES], panelProfile[jp::PROFILE_BYTES];
constexpr uint16_t settingsKey = jp::STORE_DEVICE + jp::PROFILES + 1;
std::vector<uint8_t> savedLights;
bool failLightWrite = false;
bool allowProfileSave = false;
int noteOffs = 0;
uint8_t radio;
std::vector<uint8_t> panelMidi;
}

extern "C" {
void jp_start(uint32_t);
void jp_init_identity();
const char *jp_device_name();
void jp_tick(uint32_t);
void jp_pad(int, uint16_t, uint32_t);
void jp_buttons(uint16_t, uint32_t);
void jp_input(int, const uint8_t *, unsigned);
void jp_send_midi(const uint8_t *bytes, int count) {
    panelMidi.assign(bytes, bytes + count);
    if ((bytes[0] & 0xf0) == 0x80) ++noteOffs;
}
unsigned smcpad_hw_trs_write(const uint8_t *, unsigned count) { return count; }
void smcpad_hw_rgb_set(uint8_t index, unsigned rgb) { padLights[index] = rgb; }
uint8_t smcpad_hw_rgb_show() { return 1; }
void smcpad_hw_button_leds(uint16_t lights) { panelLights = lights; }
void smcpad_hw_km_frame(uint8_t *frame) { std::memset(frame, 0xff, 16); }
int syscfg_read(uint16_t key, void *data, uint16_t count) {
    if (key == jp::STORE_DEVICE && count == sizeof(panelDevice)) std::memcpy(data, panelDevice, count);
    else if (key == jp::STORE_DEVICE + 1 && count == sizeof(panelProfile)) std::memcpy(data, panelProfile, count);
    else if (key == settingsKey && count == savedLights.size()) std::memcpy(data, savedLights.data(), count);
    else return -1;
    return count;
}
int syscfg_write(uint16_t key, void *data, uint16_t count) {
    if (allowProfileSave && key == jp::STORE_DEVICE && count == sizeof(panelDevice)) {
        std::memcpy(panelDevice, data, count);
        return count;
    }
    if (allowProfileSave && key == jp::STORE_DEVICE + 1 && count == sizeof(panelProfile)) {
        std::memcpy(panelProfile, data, count);
        return count;
    }
    assert(key == settingsKey && count == 3);
    if (failLightWrite) return -1;
    const auto *bytes = static_cast<const uint8_t *>(data);
    savedLights.assign(bytes, bytes + count);
    return count;
}
int ble_smcpad_set_enabled(uint8_t enabled) { radio = enabled; return 0; }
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
            assert(panelMidi.empty() && panelLights == bluetooth);
            jp_buttons(0, ++now);
            jp_tick(now);
            continue;
        }
        checkMidi(true);
        assert(panelLights == (bluetooth | bit));
        panelMidi.clear();
        jp_buttons(0, ++now);
        jp_tick(now);
        if (mode == jp::MODE_TOGGLE) {
            assert(panelMidi.empty() && panelLights == (bluetooth | bit));
            jp_buttons(bit, ++now);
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

static void checkTwoLevelLights() {
    jp::Profile p;
    jp::defaultProfile(p, jp::SIDE_RIGHT);
    p.ledMode = jp::LED_HOST;
    for (int pad = 0; pad < jp::PADS; ++pad)
        p.ctl[pad] = {jp::MSG_NOTE, 3, uint8_t(40 + pad), jp::MODE_MOMENTARY, 0, 1, 2, 0};
    jp::serializeProfile(p, panelProfile);
    const auto configure = [](uint8_t enabled, uint8_t inactive, uint8_t active, uint8_t status) {
        const uint8_t request[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SET_PAD_LIGHTS, enabled, inactive, active, 0xf7};
        jp_input(jp::Engine::PORT_BLE_CFG, request, sizeof request);
        assert(panelMidi[4] == (jp::CMD_SET_PAD_LIGHTS | jp::REPLY) && panelMidi[5] == status);
        jp_tick(1);
    };
    const auto feedback = [](int pad, uint8_t velocity) {
        const uint8_t note[] = {0x93, uint8_t(40 + pad), velocity};
        jp_input(pad & 1 ? jp::Engine::PORT_USB : jp::Engine::PORT_BLE_MIDI, note, sizeof note);
        jp_tick(2);
    };
    const auto idle = [](uint8_t brightness) {
        for (const auto rgb : padLights) assert(rgb == jp::paletteRgb(2, brightness));
    };
    jp_start(0);
    idle(0);
    const auto buttons = panelLights;
    configure(1, 13, 93, jp::ST_OK);
    idle(13);
    for (int pad = 0; pad < jp::PADS; ++pad) {
        feedback(pad, 60);
        assert(padLights[pad] == jp::paletteRgb(2, 93));
        feedback(pad, 0);
        idle(13);
    }
    const uint8_t rgb[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SET_RGB, 0, 12, 0, 0, 0xf7};
    jp_input(jp::Engine::PORT_USB, rgb, sizeof rgb);
    jp_tick(2);
    assert(padLights[0] == jp::paletteRgb(2, 93));
    const uint8_t clearRgb[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SET_RGB, 127, 0, 0, 0, 0xf7};
    jp_input(jp::Engine::PORT_USB, clearRgb, sizeof clearRgb);
    jp_tick(2);
    idle(13);
    assert(panelLights == buttons);
    configure(1, 44, 93, jp::ST_OK);
    configure(1, 93, 44, jp::ST_BAD_ARGS);
    failLightWrite = true;
    configure(0, 44, 93, jp::ST_STORE_ERROR);
    failLightWrite = false;
    idle(44);
    jp_start(0);
    idle(44);
    configure(0, 44, 93, jp::ST_OK);
    idle(0);
    feedback(0, 60);
    assert(padLights[0] == jp::paletteRgb(2, 60));
    jp_start(0);
    const uint8_t hello[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_HELLO, 0xf7};
    jp_input(jp::Engine::PORT_USB, hello, sizeof hello);
    assert(panelMidi[18] == 0 && panelMidi[19] == 44 && panelMidi[20] == 93);
    assert(panelMidi[21] == 1);
}

static void checkIndividualPadLights() {
    jp::Profile p;
    jp::defaultProfile(p, jp::SIDE_RIGHT);
    p.ledMode = jp::LED_LOCAL;
    for (int q = 0; q < jp::PADS; ++q)
        p.ctl[q] = {jp::MSG_NOTE, 3, uint8_t(40 + q), jp::MODE_MOMENTARY, 2, 2, 0, jp::PAD_LIGHT_INHERIT};
    p.ctl[0].d = jp::PAD_LIGHT_OFF;
    p.ctl[1].d = jp::PAD_LIGHT_ON;
    jp::serializeProfile(p, panelProfile);
    savedLights = {1, 18, 96}; // inherited 0.8.5 setting
    jp_start(0);
    assert(padLights[0] == jp::paletteRgb(2, 32));
    assert(padLights[1] == jp::paletteRgb(2, 18));
    assert(padLights[2] == jp::paletteRgb(2, 18));
    jp_pad(0, 900, 1);
    jp_pad(0, 900, 30);
    const int before = noteOffs;
    p.ctl[0].d = jp::PAD_LIGHT_ON;
    p.ctl[1].d = jp::PAD_LIGHT_OFF;
    jp::serializeProfile(p, panelProfile);
    std::vector<uint8_t> request = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SET_PROFILE, 0};
    uint8_t packed[2000];
    const size_t size = jp::pack7(panelProfile, sizeof panelProfile, packed);
    request.insert(request.end(), packed, packed + size);
    request.push_back(0xf7);
    jp_input(jp::Engine::PORT_BLE_CFG, request.data(), request.size());
    jp_tick(31);
    assert(noteOffs == before);
    assert(padLights[0] == jp::paletteRgb(2, 96));
    assert(padLights[1] == jp::paletteRgb(2, 32));
    jp_pad(0, 0, 32);
    assert(noteOffs == before + 1);
    // Destroy the old flash snapshot. SAVE must recreate it from the edited profile.
    std::memset(panelProfile, 0, sizeof panelProfile);
    const uint8_t save[] = {0xf0, 0x7d, 0x4a, 0x50, jp::CMD_SAVE, 0xf7};
    allowProfileSave = true;
    jp_input(jp::Engine::PORT_USB, save, sizeof save);
    allowProfileSave = false;
    jp_start(0);
    assert(padLights[0] == jp::paletteRgb(2, 18));
    assert(padLights[1] == jp::paletteRgb(2, 32));
}

int main() {
    for (const jp::Side side : {jp::SIDE_RIGHT, jp::SIDE_LEFT})
        for (const uint8_t mode : {jp::MODE_MOMENTARY, jp::MODE_TOGGLE})
            for (const uint8_t type : {jp::MSG_NOTE, jp::MSG_CC})
                checkPhysicalLights(side, mode, type);
    checkTwoLevelLights();
    checkIndividualPadLights();

    factory005::BluetoothPanel panel(100);
    assert(!panel.sampleDue(119));
    assert(panel.sampleDue(120));
    assert(!panel.sampleDue(139));
    assert(panel.sampleDue(140));

    for (int i = 0; i < 10; ++i) assert(!panel.toggleRequested(true));
    for (int i = 0; i < 3; ++i) assert(!panel.toggleRequested(false));
    for (int i = 0; i < 43; ++i) assert(!panel.toggleRequested(true)); // 3 debounce + 40 hold
    assert(panel.toggleRequested(true));                             // 41st hold tick
    for (int i = 0; i < 100; ++i) assert(!panel.toggleRequested(true));
    for (int i = 0; i < 3; ++i) assert(!panel.toggleRequested(false));
    for (int i = 0; i < 43; ++i) assert(!panel.toggleRequested(true));
    assert(panel.toggleRequested(true));

    assert(panel.ledOn(true, false, 100));
    assert(panel.ledOn(true, false, 699));
    assert(!panel.ledOn(true, false, 700));
    assert(!panel.ledOn(true, false, 1299));
    assert(panel.ledOn(true, false, 1300));
    assert(panel.ledOn(true, true, 1900));
    assert(!panel.ledOn(false, true, 1900));
    assert(!panel.ledOn(true, false, 1900));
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
