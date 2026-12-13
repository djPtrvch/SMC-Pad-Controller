// Exercise the factory SDK's wire encoder and button LED matrix on the host.
#include "smcpad_logic.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    u32 rgb[SMCPAD_NUM_RGB] = {0};
    u8 frame[SMCPAD_WS_BUF_LEN];
    // A WS2812B variant can require 280 us of continuous low after a frame.
    assert(SMCPAD_WS_TAIL * 8 >= 280 * 8);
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

    // Check the actual SPI symbols produced for each primary at full power
    // and under the all-pads current budget. The sequence on wire is G, R, B.
    const u32 primary[] = {0xFF0000, 0x00FF00, 0x0000FF};
    const int shift[] = {8, 16, 0};
    for (int c = 0; c < 3; ++c) {
        for (int dim = 0; dim < 2; ++dim) {
            memset(rgb, 0, sizeof rgb);
            rgb[0] = dim ? (primary[c] & 0x181818) : primary[c];
            smcpad_ws_encode(frame, rgb, dim ? 64 : 255);
            u32 grb = 0;
            const int start = SMCPAD_WS_LEAD + smcpad_rgb_chain_pos[0] * 24;
            for (int bit = 0; bit < 24; ++bit) {
                const u8 symbol = frame[start + bit];
                assert(symbol == SMCPAD_WS_ONE || symbol == SMCPAD_WS_ZERO);
                grb = (grb << 1) | (symbol == SMCPAD_WS_ONE);
            }
            assert(grb == ((dim ? 6u : 255u) << shift[c]));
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
