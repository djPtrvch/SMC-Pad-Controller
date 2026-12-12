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
    void enterBootloader() override {}
};

int main() {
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
