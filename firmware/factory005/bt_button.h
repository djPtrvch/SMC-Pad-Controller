#pragma once
#include <stdint.h>

// SMC-PAD_005: key scan at 0x1E0F01C, BT handler at 0x1E1112A,
// and LED service at 0x1E106D6. Both periodic services use 20 ms ticks.
namespace factory005 {
constexpr int BluetoothButton = 0;
constexpr int BluetoothMatrixStep = 3;
void setShortcut(uint8_t command);

class BluetoothPanel {
    static constexpr uint32_t tickMs = 20;
    static constexpr uint32_t halfBlinkMs = 30 * 20;
    uint32_t lastSample;
    uint32_t blinkStarted;
    uint8_t held = 0, released = 0;
    bool switched = false;
    bool choosing = false;

public:
    explicit BluetoothPanel(uint32_t now = 0) : lastSample(now), blinkStarted(now) {}

    bool sampleDue(uint32_t now) {
        const uint32_t elapsed = now - lastSample;
        if (elapsed < tickMs) return false;
        lastSample += (elapsed / tickMs) * tickMs;
        return true;
    }

    enum Action { None, Toggle, SwitchPeer };

    void consume(bool down = true) {
        if (down || held) switched = true;
    }

    Action sample(bool down) {
        if (down) {
            released = 0;
            if (held < 150 && ++held == 150 && !switched) {
                switched = true;
                return SwitchPeer;
            }
        } else if ((held || switched) && ++released == 3) {
            const bool toggle = held >= 44 && !switched;
            held = released = 0;
            switched = false;
            return toggle ? Toggle : None;
        }
        return None;
    }

    void discover(uint32_t now) { choosing = true; blinkStarted = now; }
    void stopDiscovery() { choosing = false; }

    bool ledOn(bool enabled, bool connected, uint32_t now) {
        if (connected) choosing = false;
        const uint32_t half = choosing ? 150 : halfBlinkMs;
        const uint32_t cycle = 2 * half;
        const uint32_t elapsed = now - blinkStarted;
        blinkStarted += (elapsed / cycle) * cycle;
        return enabled && (connected || elapsed % cycle < half);
    }
};
}
