// Exercise the factory SDK's wire encoder and button LED matrix on the host.
#include "smcpad_logic.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    // Stock key matrix positions, including the upper mode buttons. One
    // noisy sample must not discard an otherwise valid short physical press.
    const u8 button_steps[SMCPAD_NUM_BUTTONS] = {3, 4, 5, 6, 7, 8, 10, 9, 1, 2};
    for (int b = 0; b < SMCPAD_NUM_BUTTONS; ++b) {
        struct smcpad_debounce db = {0};
        u8 matrix[SMCPAD_KM_STEPS];
        memset(matrix, 0xff, sizeof matrix);
        matrix[button_steps[b]] &= ~(1u << 1);
        const u16 mask = smcpad_km_buttons_raw(matrix);
        assert(mask == (1u << b));
        for (int i = 0; i < 12; ++i) assert(!smcpad_debounce_step(&db, mask, 16));
        assert(!smcpad_debounce_step(&db, 0, 16));
        for (int i = 0; i < 4; ++i) assert(!smcpad_debounce_step(&db, mask, 16));
        assert(smcpad_debounce_step(&db, mask, 16) == mask);
        for (int i = 0; i < 16; ++i) assert(!smcpad_debounce_step(&db, mask, 16));
        for (int i = 0; i < 15; ++i) assert(!smcpad_debounce_step(&db, 0, 16));
        assert(smcpad_debounce_step(&db, 0, 16) == mask);
    }
    u32 rgb[SMCPAD_NUM_RGB] = {0};
    u8 frame[SMCPAD_WS_BUF_LEN];
    // A WS2812B variant can require 280 us of continuous low after a frame.
    assert(SMCPAD_WS_LEAD >= 280 && SMCPAD_WS_TAIL >= 280);
    const u8 stock_chain[SMCPAD_NUM_RGB] = {11, 4, 2, 7, 10, 14, 6, 9, 0, 5, 15, 1, 13, 12, 8, 3};
    for (u8 pad = 0; pad < SMCPAD_NUM_RGB; ++pad) {
        assert(smcpad_rgb_chain_pos[pad] == stock_chain[pad]);
        memset(rgb, 0xff, sizeof rgb);
        rgb[pad] = 0;
        for (int brightness = 64; brightness <= 191; brightness += 127) {
            smcpad_ws_encode(frame, rgb, (u8)brightness);
            const int start = SMCPAD_WS_LEAD + smcpad_rgb_chain_pos[pad] * 24;
            for (int bit = SMCPAD_WS_LEAD; bit < SMCPAD_WS_BUF_LEN - SMCPAD_WS_TAIL; ++bit) {
                if (bit >= start && bit < start + 24) assert(frame[bit] == SMCPAD_WS_ZERO);
                else assert(frame[bit] == SMCPAD_WS_ZERO || frame[bit] == SMCPAD_WS_ONE);
            }
            for (int n = 0; n < SMCPAD_WS_LEAD; ++n)
                assert(!frame[n]);
            for (int n = SMCPAD_WS_BUF_LEN - SMCPAD_WS_TAIL; n < SMCPAD_WS_BUF_LEN; ++n)
                assert(!frame[n]);
        }
    }

    memset(rgb, 0, sizeof rgb);
    memset(frame, SMCPAD_WS_ONE, sizeof frame);
    smcpad_ws_encode(frame, rgb, 255);
    for (int i = 0; i < SMCPAD_WS_BUF_LEN; ++i) {
        const int payload = i >= SMCPAD_WS_LEAD && i < SMCPAD_WS_BUF_LEN - SMCPAD_WS_TAIL;
        assert(frame[i] == (payload ? SMCPAD_WS_ZERO : 0));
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

    // Fixed sequencer colours go through the same SPI path at unit scale.
    const u32 seq_rgb[] = {0, 0x020202, 0x404040, 0x785a00};
    const u32 seq_grb[] = {0, 0x020202, 0x404040, 0x5a7800};
    for (int pad = 0; pad < 4; ++pad) rgb[pad] = seq_rgb[pad];
    smcpad_ws_encode(frame, rgb, 255);
    for (int pad = 0; pad < 4; ++pad) {
        u32 grb = 0;
        const int start = SMCPAD_WS_LEAD + smcpad_rgb_chain_pos[pad] * 24;
        for (int bit = 0; bit < 24; ++bit)
            grb = (grb << 1) | (frame[start + bit] == SMCPAD_WS_ONE);
        assert(grb == seq_grb[pad]);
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
