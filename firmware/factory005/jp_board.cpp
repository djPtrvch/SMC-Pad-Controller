// The C SDK task invokes the portable engine after its VM and peripherals are ready.
#include "jp_engine.h"
#include "bt_button.h"
#include <stdlib.h>

#ifdef __PI32V2__
void operator delete(void *ptr) noexcept { free(ptr); }
inline void *operator new(size_t, void *p) noexcept { return p; }
#else
#include <new>
#endif

extern "C" {
void jp_send_midi(const uint8_t *, int);
unsigned smcpad_hw_trs_write(const uint8_t *, unsigned);
void smcpad_hw_rgb_set(uint8_t, unsigned);
uint8_t smcpad_hw_rgb_show();
void smcpad_hw_rgb_refresh();
void smcpad_hw_button_leds(uint16_t);
void smcpad_hw_km_frame(uint8_t *);
int syscfg_read(uint16_t, void *, uint16_t);
int syscfg_write(uint16_t, void *, uint16_t);
int ble_smcpad_set_enabled(uint8_t);
uint8_t ble_smcpad_enabled(void);
uint32_t ble_smcpad_connected(void);
void ble_smcpad_switch_peer(void);
uint8_t ble_smcpad_handoff_pending(void);
void smcpad_hw_rgb_brightness(uint8_t);
extern const uint8_t smcpad_rgb_chain_pos[16];
}

namespace {
volatile uint8_t reportedSide = jp::SIDE_RIGHT;

class Board final : public jp::Hal {
    static constexpr uint16_t bluetoothMask = 1u << factory005::BluetoothButton;
    uint16_t lights = 0;
    __attribute__((noinline)) void setLight(uint16_t mask, bool on) {
        if (bool(lights & mask) == on) return;
        lights ^= mask;
        smcpad_hw_button_leds(lights);
    }
public:
    bool dirty = false;
    void midiOut(const uint8_t *m, int n) override { jp_send_midi(m, n); }
    void dinOut(const uint8_t *m, int n) override { smcpad_hw_trs_write(m, n); }
    unsigned rgbLoad = 0;
    void padRgb(int p, uint32_t rgb) override {
        if (p == 0) rgbLoad = 0;
        rgbLoad += (rgb >> 16) + ((rgb >> 8) & 255) + (rgb & 255);
        smcpad_hw_rgb_set(p, rgb);
    }
    void padShow(bool force) override {
        if (force) smcpad_hw_rgb_refresh();
        dirty = true;
    }
    void flushPads() {
        // Increase peak intensity while staying within the old all-white power budget.
        const unsigned budget = 16 * 3 * 255 * 65;
        const unsigned scale = rgbLoad <= budget / 256 ? 256 : budget / rgbLoad;
        smcpad_hw_rgb_brightness(scale - 1);
        dirty = !smcpad_hw_rgb_show();
    }
    void buttonLed(int b, bool on) override {
        if (b != factory005::BluetoothButton) setLight(uint16_t(1u << b), on);
    }
    void setBluetoothLed(bool on) { setLight(bluetoothMask, on); }
    int storeRead(int k, void *b, int n) override { return syscfg_read(k, b, n); }
    int storeWrite(int k, const void *b, int n) override {
        return syscfg_write(k, const_cast<void *>(b), n);
    }
    void setBluetooth(bool on) override { ble_smcpad_set_enabled(on); }
    uint8_t ledIndex(int pad) const override { return smcpad_rgb_chain_pos[pad]; }
    void setSide(jp::Side side) override { reportedSide = side; }
    // Factory OTA runs inside the active RCSP server. There is no DFU runtime.
    void enterBootloader() override { setBluetooth(true); }
};
Board *board;
jp::Engine *engine;
factory005::BluetoothPanel bluetoothPanel;
constexpr uint16_t bluetoothBit = 1u << factory005::BluetoothButton;
constexpr uint16_t padBankBit = 1u << 1;
constexpr uint32_t chordWindowMs = 120;
uint16_t lastButtons, pendingButtons, consumedButtons;
uint32_t bankPressedAt[3];
bool scaleHeld;
uint8_t shortcutMode;

void shortcutEvent(uint8_t value) {
    const uint8_t bytes[] = {0xf0, 0x7d, 0x4a, 0x50, jp::EV_BT_SHORTCUT, value, 0xf7};
    jp_send_midi(bytes, sizeof bytes);
}

bool rightShortcut(uint16_t buttons) {
    return reportedSide == jp::SIDE_RIGHT &&
        (shortcutMode == 2 || (buttons & bluetoothBit));
}

void useRightShortcut(uint8_t value) {
    if (lastButtons & 1) bluetoothPanel.consume();
    shortcutEvent(value);
}
}

void factory005::setShortcut(uint8_t command) {
    if (command <= 2) shortcutMode = command;
    else if (command == 3 && reportedSide == jp::SIDE_LEFT) bluetoothPanel.consume(lastButtons & 1);
}

extern "C" void jp_init_identity() {
    uint8_t data[jp::DEVICE_BYTES];
    // Device config starts with the format byte and side. USB can enumerate
    // before the engine loads the remaining settings.
    reportedSide = syscfg_read(jp::STORE_DEVICE, data, sizeof data) == sizeof data &&
        data[0] == jp::FORMAT_VERSION && data[1] == jp::SIDE_LEFT ? jp::SIDE_LEFT : jp::SIDE_RIGHT;
}

extern "C" const char *jp_device_name() {
    return reportedSide == jp::SIDE_LEFT ? "JAMboPAD LEFT" : "JAMboPAD RIGHT";
}

extern "C" void jp_start(uint32_t now) {
    alignas(Board) static uint8_t hw[sizeof(Board)];
    alignas(jp::Engine) static uint8_t state[sizeof(jp::Engine)];
    board = new(hw) Board();
    engine = new(state) jp::Engine(*board);
    bluetoothPanel = factory005::BluetoothPanel(now);
    lastButtons = pendingButtons = consumedButtons = shortcutMode = 0;
    scaleHeld = false;
    engine->begin(now);
}
extern "C" void jp_tick(uint32_t now) {
    engine->tick(now);
    if (board->dirty) board->flushPads();
}
extern "C" void jp_pad(int p, uint16_t raw, uint32_t now) { engine->padSample(p, raw, now); }
extern "C" void jp_knob(int k, int delta) {
    // Bottom-right of the right board is position 16 in JAMbo's 4×4 grid.
    if (k == 1 && shortcutMode && rightShortcut(lastButtons)) {
        const int steps = delta < -32 ? -32 : delta > 32 ? 32 : delta;
        useRightShortcut(64 + steps);
    } else {
        engine->knobEvent(k, delta);
    }
}
extern "C" void jp_buttons(uint16_t mask, uint32_t now) {
    const uint16_t changed = mask ^ lastButtons;
    lastButtons = mask;
    if ((changed & 1) && reportedSide == jp::SIDE_LEFT) shortcutEvent(mask & 1);
    const bool local = mask & bluetoothBit;
    const bool right = reportedSide == jp::SIDE_RIGHT;
    const bool remote = right && shortcutMode == 2;
    if (scaleHeld && (!local || !(mask & padBankBit))) {
        scaleHeld = false;
        engine->scaleShortcut(false);
    }
    for (int b = 0; b < jp::BUTTONS; ++b) {
        const uint16_t bit = 1u << b;
        const bool down = mask & bit;
        const bool edge = changed & bit;
        if (edge && down) {
            if (b == 1 || b == 2) {
                pendingButtons |= bit;
                bankPressedAt[b] = now;
            } else if (b != factory005::BluetoothButton && (local || remote)) {
                consumedButtons |= bit;
                if (local) {
                    bluetoothPanel.consume();
                    if (engine->allowsModeSwitch(b)) engine->toggleButtonMode(b);
                }
                continue;
            }
        }
        if (pendingButtons & bit) {
            const uint32_t age = now - bankPressedAt[b];
            if (down && age <= chordWindowMs && (local || remote)) {
                pendingButtons &= ~bit;
                consumedButtons |= bit;
                if (local) bluetoothPanel.consume();
                if (right) {
                    // A forwarded left BT hold only assigns right PAD BANK.
                    if (local || b == 1) shortcutEvent(b + 1);
                } else if (b == 2) {
                    shortcutEvent(4);
                } else {
                    scaleHeld = true;
                    engine->scaleShortcut(true);
                }
                continue;
            }
            if (down && age < chordWindowMs) continue;
            pendingButtons &= ~bit;
            engine->buttonEvent(b, true, now);
            if (down) continue;
        } else if (consumedButtons & bit) {
            if (!down) consumedButtons &= ~bit;
            continue;
        } else if (!edge) {
            continue;
        }
        engine->buttonEvent(b, down, now);
    }
    if (bluetoothPanel.sampleDue(now)) {
        uint8_t frame[16];
        smcpad_hw_km_frame(frame);
        // PC1 is the active-low key row. Reading the raw matrix avoids debouncing twice.
        const auto action = bluetoothPanel.sample(!(frame[factory005::BluetoothMatrixStep] & (1u << 1)));
        if (action == factory005::BluetoothPanel::Toggle) {
            bluetoothPanel.stopDiscovery();
            engine->setBluetooth(!ble_smcpad_enabled());
        } else if (action == factory005::BluetoothPanel::SwitchPeer) {
            engine->setBluetooth(true);
            if (reportedSide == jp::SIDE_LEFT) shortcutEvent(0);
            ble_smcpad_switch_peer();
            bluetoothPanel.discover(now);
        }
    }
    board->setBluetoothLed(bluetoothPanel.ledOn(ble_smcpad_enabled(),
        ble_smcpad_connected() && !ble_smcpad_handoff_pending(), now));
}
extern "C" void jp_ble_reset(void) {
    shortcutMode = 0;
    engine->midiReset(jp::Engine::PORT_BLE_MIDI);
    engine->midiReset(jp::Engine::PORT_BLE_CFG);
}
extern "C" void jp_input(int port, const uint8_t *data, unsigned len) {
    for (unsigned i = 0; i < len; ++i)
        engine->midiIn(data[i], static_cast<jp::Engine::Port>(port));
}
