// Exercise the factory SDK's wire encoder and button LED matrix on the host.
#include "smcpad_logic.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    u32 rgb[SMCPAD_NUM_RGB] = {0};
    u8 frame[SMCPAD_WS_BUF_LEN];
    // A WS2812B variant can require 280 us of continuous low after a frame.
    assert(SMCPAD_WS_TAIL * 8 >= 280 * 6);
    for (u8 pad = 0; pad < SMCPAD_NUM_RGB; ++pad) {
        memset(rgb, 0xff, sizeof rgb);
        rgb[pad] = 0;
        for (int brightness = 64; brightness <= 191; brightness += 127) {
            smcpad_ws_encode(frame, rgb, (u8)brightness);
            const int start = SMCPAD_WS_LEAD + smcpad_rgb_chain_pos[pad] * 24;
            for (int bit = SMCPAD_WS_LEAD; bit < SMCPAD_WS_BUF_LEN - SMCPAD_WS_TAIL; ++bit) {
                if (bit >= start && bit < start + 24) assert(frame[bit] == SMCPAD_WS_ZERO);
                else assert(frame[bit] == SMCPAD_WS_ZERO || frame[bit] == SMCPAD_WS_ONE);
            }
            for (int n = SMCPAD_WS_BUF_LEN - SMCPAD_WS_TAIL; n < SMCPAD_WS_BUF_LEN; ++n)
                assert(!frame[n]);
        }
    }

    u8 phase[SMCPAD_BLED_PHASES];
    const u8 positions[SMCPAD_NUM_BUTTONS] = {0x22, 0x21, 0x20, 0x10, 0x03, 0x12, 0x01, 0x11, 0x02, 0x00};
    for (int b = 0; b < SMCPAD_NUM_BUTTONS; ++b) {
        // The disabled phase/segment stays blank even with every neighbour on.
        smcpad_bled_phases(((1u << SMCPAD_NUM_BUTTONS) - 1) ^ (1u << b), phase);
        assert(!(phase[positions[b] >> 4] & (1u << (positions[b] & 15))));
        smcpad_bled_phases(1u << b, phase);
        for (int p = 0; p < SMCPAD_BLED_PHASES; ++p)
            assert(phase[p] == (p == (positions[b] >> 4) ? 1u << (positions[b] & 15) : 0));
    }
}
