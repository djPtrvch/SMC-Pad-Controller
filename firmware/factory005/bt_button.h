#pragma once
#include <stdint.h>

// SMC-PAD_005: key scan at 0x1E0F01C, BT handler at 0x1E1112A,
// and LED service at 0x1E106D6. Both periodic services use 20 ms ticks.
namespace factory005 {
constexpr int BluetoothButton = 0;
constexpr int BluetoothMatrixStep = 3;

class BluetoothPanel {
    static constexpr uint32_t tickMs = 20;
    static constexpr uint32_t halfBlinkMs = 30 * 20;
    enum KeyState { Idle, Pressed, Held };
    uint32_t lastSample;
    uint32_t blinkStarted;
    KeyState state = Idle;
    uint8_t samples = 0;

public:
    explicit BluetoothPanel(uint32_t now = 0) : lastSample(now), blinkStarted(now) {}

    bool sampleDue(uint32_t now) {
        const uint32_t elapsed = now - lastSample;
        if (elapsed < tickMs) return false;
        lastSample += (elapsed / tickMs) * tickMs;
        return true;
    }

    // Called once per 20 ms sample of the physical matrix, as in the stock key scanner.
    bool toggleRequested(bool down) {
        if (!down) {
            if (state == Idle || ++samples >= 3) {
                state = Idle;
                samples = 0;
            }
            return false;
        }
        switch (state) {
            case Idle:
                if (++samples == 3) {
                    state = Pressed;
                    samples = 0;
                }
                break;
            case Pressed:
                if (++samples == 41) {
                    state = Held;
                    samples = 0;
                    return true;
                }
                break;
            case Held:
                samples = 0;
                break;
        }
        return false;
    }

    bool ledOn(bool enabled, bool connected, uint32_t now) {
        constexpr uint32_t cycle = 2 * halfBlinkMs;
        const uint32_t elapsed = now - blinkStarted;
        blinkStarted += (elapsed / cycle) * cycle;
        return enabled && (connected || elapsed % cycle < halfBlinkMs);
    }
};
}
