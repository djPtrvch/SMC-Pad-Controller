// Host tests of the firmware engine: g++ -std=c++17 (tests/host/run.sh).
// Also writes tests/vectors/vectors.json, which the web tests compare against.
#include "../../firmware/JamboPad/jp_engine.h"
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

using namespace jp;

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); failures++; } } while (0)

struct MockHal : Hal {
    std::vector<std::vector<uint8_t>> out;
    std::vector<uint8_t> din;
    void dinOut(const uint8_t *m, int n) override { din.insert(din.end(), m, m + n); }
    std::map<int, std::vector<uint8_t>> store;
    uint32_t rgb[16] = {};
    bool led[10] = {};
    int shows = 0;
    bool boot = false;
    void midiOut(const uint8_t *m, int n) override { out.emplace_back(m, m + n); }
    void padRgb(int p, uint32_t c) override { rgb[p] = c; }
    void padShow(bool) override { shows++; }
    void buttonLed(int b, bool on) override { led[b] = on; }
    int storeRead(int key, void *buf, int len) override {
        auto it = store.find(key);
        if (it == store.end() || (int)it->second.size() != len) return -1;
        memcpy(buf, it->second.data(), len);
        return len;
    }
    int storeWrite(int key, const void *buf, int len) override {
        store[key].assign((const uint8_t *)buf, (const uint8_t *)buf + len);
        return len;
    }
    void enterBootloader() override { boot = true; }
    int bt = -1;
    void setBluetooth(bool on) override { bt = on; }
    std::vector<uint8_t> last() { return out.empty() ? std::vector<uint8_t>() : out.back(); }
};

static void feed(Engine &e, const std::vector<uint8_t> &bytes, Engine::Port port = Engine::PORT_USB) {
    for (uint8_t b : bytes) e.midiIn(b, port);
}

static std::vector<uint8_t> sysex(uint8_t cmd, std::vector<uint8_t> payload) {
    std::vector<uint8_t> m = {0xF0, 0x7D, 0x4A, 0x50, cmd};
    m.insert(m.end(), payload.begin(), payload.end());
    m.push_back(0xF7);
    return m;
}

static void setProfile(Engine &engine, int i, const Profile &profile) {
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(profile, raw);
    const size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> payload = {(uint8_t)i};
    payload.insert(payload.end(), packed, packed + n);
    feed(engine, sysex(CMD_SET_PROFILE, payload), Engine::PORT_BLE_CFG);
}

// a hit: rises to `peak` and holds `holdMs`, sampled every 3 ms (about the pad scan rate)
static void hit(Engine &e, int pad, uint16_t peak, uint32_t &t, int holdMs = 30) {
    for (int k = 1; k <= 3; k++) { e.padSample(pad, peak * k / 3, t); t += 3; }
    for (int k = 0; k < holdMs / 3; k++) { e.padSample(pad, peak, t); t += 3; }
    e.padSample(pad, 0, t); t += 3;
}

static void testPacking() {
    uint8_t in[300], packed[400], back[300];
    for (int i = 0; i < 300; i++) in[i] = (uint8_t)(i * 37 + 11);
    size_t n = pack7(in, 300, packed);
    CHECK(n == packedSize(300));
    for (size_t i = 0; i < n; i++) CHECK(packed[i] < 128);
    CHECK(unpack7(packed, n, back) == 300);
    CHECK(memcmp(in, back, 300) == 0);
}

static void testProfileRoundTrip() {
    Profile p, q;
    defaultProfile(p, SIDE_LEFT);
    p.sens.curve = CURVE_CUSTOM;
    p.sens.atMode = AT_POLY;
    p.ctl[CTL_BUTTON0 + 4].type = MSG_CC;
    p.ctl[CTL_BUTTON0 + 4].mode = MODE_TOGGLE;
    uint8_t buf[PROFILE_BYTES];
    serializeProfile(p, buf);
    CHECK(deserializeProfile(buf, q));
    uint8_t buf2[PROFILE_BYTES];
    serializeProfile(q, buf2);
    CHECK(memcmp(buf, buf2, PROFILE_BYTES) == 0);
    buf[0] = 99;
    CHECK(!deserializeProfile(buf, q));
}

static void testGeometry() {
    for (int s = 0; s < 2; s++) {
        Side side = (Side)s;
        for (int p = 0; p < PADS; p++) { int r, c; padPosition(side, p, r, c); CHECK(padAt(side, r, c) == p); }
        for (int k = 0; k < KNOBS; k++) { int r, c; knobPosition(side, k, r, c); CHECK(knobAt(side, r, c) == k); }
        for (int b = 0; b < BUTTONS; b++) CHECK(buttonAt(side, buttonSlot(side, b)) == b);
    }
    int r, c;
    padPosition(SIDE_RIGHT, 0, r, c); CHECK(r == 3 && c == 0);      // bottom-left
    padPosition(SIDE_LEFT, 0, r, c); CHECK(r == 0 && c == 3);       // turned: top-right
}

static void testDefaults() {
    Profile l, r;
    defaultProfile(l, SIDE_LEFT);
    defaultProfile(r, SIDE_RIGHT);
    // knobs: CC = row * 4 + column of the JAMbo 4x4 grid, all 16 numbers used once
    bool used[16] = {};
    for (int k = 0; k < KNOBS; k++) {
        used[l.ctl[CTL_KNOB0 + k].number] = true;
        used[r.ctl[CTL_KNOB0 + k].number] = true;
    }
    for (int i = 0; i < 16; i++) CHECK(used[i]);
    // the left unit's top-left knob is JAMbo's knob 1.1 (CC 0), the right unit's top-right CC 3
    CHECK(l.ctl[CTL_KNOB0 + knobAt(SIDE_LEFT, 0, 0)].number == 0);
    CHECK(r.ctl[CTL_KNOB0 + knobAt(SIDE_RIGHT, 0, 1)].number == 3);
    // pads: 36 at the bottom-left as the unit sits
    CHECK(l.ctl[padAt(SIDE_LEFT, 3, 0)].number == 36);
    CHECK(r.ctl[padAt(SIDE_RIGHT, 0, 3)].number == 51);
}

static void testVelocity() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    uint32_t t = 0;
    hal.out.clear();
    hit(e, 5, 960, t);
    CHECK(hal.out.size() >= 2);
    CHECK(hal.out[0][0] == 0x92 && hal.out[0][2] == 127);           // right unit: channel 3
    CHECK(hal.out.back()[0] == 0x82);
    hal.out.clear();
    hit(e, 5, 555, t);                                              // halfway
    CHECK(hal.out[0][2] == 63 || hal.out[0][2] == 64);
    hal.out.clear();
    hit(e, 5, 100, t);                                              // below the threshold
    CHECK(hal.out.empty());
}

static void testCurves() {
    Sensitivity s;
    Profile p;
    defaultProfile(p, SIDE_RIGHT);
    s = p.sens;
    uint8_t lut[128];
    for (int c = 0; c < CURVE_COUNT; c++) {
        s.curve = (uint8_t)c;
        buildVelocityLut(s, lut);
        for (int x = 1; x < 128; x++) {
            CHECK(lut[x] >= 1 && lut[x] <= 127);
            if (c != CURVE_FIXED && x > 1) CHECK(lut[x] >= lut[x - 1]);   // never falls
        }
        if (c != CURVE_FIXED) { CHECK(lut[1] == 1); CHECK(lut[127] == 127); }
    }
    s.curve = CURVE_LINEAR; s.velMin = 40; s.velMax = 100;
    buildVelocityLut(s, lut);
    CHECK(lut[1] == 40 && lut[127] == 100);
    s.curve = CURVE_FIXED; s.fixedVelocity = 90;
    buildVelocityLut(s, lut);
    CHECK(lut[1] == 90 && lut[127] == 90);
}

static void testGain() {
    Profile p;
    defaultProfile(p, SIDE_RIGHT);
    CHECK(linearVelocity(p.sens, 0, 555) == 63);
    p.sens.padGain[0] = 150;
    CHECK(linearVelocity(p.sens, 0, 555) > 100);
}

static void testKnobs() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    hal.out.clear();
    int k = 0;
    const Control &x = e.activeProfile().ctl[CTL_KNOB0 + k];
    e.knobEvent(k, 1);
    CHECK(hal.last()[0] == (0xB0 | x.channel) && hal.last()[1] == x.number && hal.last()[2] == 1);
    e.knobEvent(k, -5);                             // down to 0
    CHECK(hal.out.size() == 2 && hal.last()[2] == 0);
    e.knobEvent(k, -1);                             // stays at 0: no message
    CHECK(hal.out.size() == 2);
    // the host moves the value (feedback), the knob continues from there
    feed(e, {(uint8_t)(0xB0 | x.channel), x.number, 100});
    e.knobEvent(k, 1);
    CHECK(hal.last()[2] == 101);
    // relative, offset 64
    Profile p = e.activeProfile();
    p.ctl[CTL_KNOB0 + k].mode = KNOB_REL64;
    p.ctl[CTL_KNOB0 + k].c = 2;
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    CHECK(hal.last()[4] == (CMD_SET_PROFILE | REPLY) && hal.last()[5] == ST_OK);
    e.knobEvent(k, -1);
    CHECK(hal.last()[2] == 62);
}

static void testButtonsAndToggle() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    hal.out.clear();
    e.buttonEvent(5, true, 0);
    CHECK(hal.last()[0] == 0x92 && hal.last()[2] == 127);
    e.buttonEvent(5, false, 10);
    CHECK(hal.last()[0] == 0x82);
    CHECK(!hal.led[5]);
    e.buttonEvent(5, true, 20);
    e.tick(20);
    CHECK(hal.led[5]);
}

static void testFeedbackLeds() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    const Control &x = e.activeProfile().ctl[3];
    feed(e, {(uint8_t)(0x90 | x.channel), x.number, 127});
    e.tick(0);
    CHECK(hal.rgb[3] == paletteRgb(x.c, 127));
    feed(e, {(uint8_t)(0x80 | x.channel), x.number, 0});
    e.tick(0);
    CHECK(hal.rgb[3] == 0);
    const Control &b = e.activeProfile().ctl[CTL_BUTTON0 + 7];
    feed(e, {(uint8_t)(0x90 | b.channel), b.number, 127});
    e.tick(0);
    CHECK(hal.led[7]);
}

static void testLiveProfileAndMidiState() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    CHECK(!e.device().sideAssigned);
    Profile p = e.activeProfile();
    const int button = 5;
    p.ctl[CTL_BUTTON0 + button] = {MSG_NOTE, 4, 79, MODE_MOMENTARY, 0, 0, 0, 0};
    p.ctl[0] = {MSG_NOTE, 4, 61, MODE_MOMENTARY, 0, 1, 1, 0};
    p.ctl[CTL_KNOB0] = {MSG_CC, 4, 8, KNOB_ABS, 0, 127, 2, 0};
    p.sens.curve = CURVE_FIXED;
    p.sens.fixedVelocity = 88;
    setProfile(e, 0, p);
    uint32_t now = 0;
    hit(e, 0, 920, now);
    CHECK(hal.out[hal.out.size() - 2] == std::vector<uint8_t>({0x94, 61, 88}));
    e.knobEvent(0, 1);
    CHECK(hal.last() == std::vector<uint8_t>({0xb4, 8, 2}));
    e.buttonEvent(button, true, now);
    CHECK(hal.last() == std::vector<uint8_t>({0x94, 79, 127}));

    p.ctl[CTL_BUTTON0 + button] = {MSG_CC, 5, 27, MODE_TOGGLE, 0, 0, 0, 0};
    setProfile(e, 0, p);
    CHECK(hal.out[hal.out.size() - 2] == std::vector<uint8_t>({0x84, 79, 0}));
    hal.out.clear();
    e.buttonEvent(button, false, ++now);
    CHECK(hal.out.empty());
    e.buttonEvent(button, true, ++now);
    e.buttonEvent(button, false, ++now);
    CHECK(hal.out == std::vector<std::vector<uint8_t>>({{0xb5, 27, 127}}));

    for (auto port : {Engine::PORT_USB, Engine::PORT_BLE_MIDI}) {
        feed(e, {0xb5, 27, 127}, port);
        e.tick(++now);
        CHECK(hal.led[button]);
        feed(e, {0xb5, 27, 0}, port);
        e.tick(++now);
        CHECK(!hal.led[button]);
        e.buttonEvent(button, true, ++now);
        e.buttonEvent(button, false, ++now);
        CHECK(hal.last() == std::vector<uint8_t>({0xb5, 27, 127}));
    }
    p.sens.onThreshold = 950;
    setProfile(e, 0, p);
    feed(e, sysex(CMD_SAVE, {}));
    e.tick(++now);
    CHECK(hal.led[button]);
    e.knobEvent(0, 1);
    CHECK(hal.last() == std::vector<uint8_t>({0xb4, 8, 4}));
    hal.out.clear();
    hit(e, 0, 920, now);
    CHECK(hal.out.empty());
    e.buttonEvent(button, true, ++now);
    e.buttonEvent(button, false, ++now);
    CHECK(hal.last() == std::vector<uint8_t>({0xb5, 27, 0}));

    p.ledMode = LED_HOST;
    setProfile(e, 0, p);
    feed(e, {0xb5, 27, 127}, Engine::PORT_BLE_MIDI);
    e.buttonEvent(button, true, ++now);
    e.tick(now);
    CHECK(hal.last() == std::vector<uint8_t>({0xb5, 27, 0}));
    CHECK(hal.led[button]);
    feed(e, {0xb5, 27, 0}, Engine::PORT_BLE_MIDI);
    e.tick(++now);
    CHECK(!hal.led[button]);

    feed(e, sysex(CMD_SELECT, {1}));
    CHECK(e.device().active == 1 && e.layer() == e.activeProfile().startLayer);
    feed(e, sysex(CMD_SET_SIDE, {SIDE_LEFT}));
    Engine rebooted(hal);
    rebooted.begin(0);
    CHECK(rebooted.device().side == SIDE_LEFT && rebooted.device().sideAssigned);
    CHECK(rebooted.profile(0).sens.onThreshold == 950);
}

static void testSysex() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    hal.out.clear();
    feed(e, sysex(CMD_HELLO, {}));
    auto r = hal.last();
    CHECK(r.size() == 18 && r[4] == (CMD_HELLO | REPLY) && r[5] == ST_OK && r[12] == PROFILES);
    // get -> set the same -> save -> a new engine on the same store reads it back
    feed(e, sysex(CMD_GET_PROFILE, {2}));
    r = hal.last();
    CHECK(r[4] == (CMD_GET_PROFILE | REPLY) && r[6] == 2);
    std::vector<uint8_t> packed(r.begin() + 7, r.end() - 1);
    CHECK(packed.size() == packedSize(PROFILE_BYTES));
    uint8_t raw[PROFILE_BYTES + 8];
    unpack7(packed.data(), packed.size(), raw);
    raw[1] = 'X';                                                   // rename
    uint8_t re[2000];
    size_t n = pack7(raw, PROFILE_BYTES, re);
    std::vector<uint8_t> pl = {2};
    pl.insert(pl.end(), re, re + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    CHECK(hal.last()[5] == ST_OK);
    feed(e, sysex(CMD_SAVE, {}));
    CHECK(hal.last()[4] == (CMD_SAVE | REPLY) && hal.last()[5] == ST_OK);
    feed(e, sysex(CMD_SET_SIDE, {SIDE_LEFT}));
    feed(e, sysex(CMD_SELECT, {2}));
    Engine e2(hal);
    e2.begin(0);
    CHECK(e2.device().side == SIDE_LEFT && e2.device().active == 2);
    CHECK(e2.profile(2).name[0] == 'X');
    // a truncated message is refused
    feed(e, sysex(CMD_SET_PROFILE, {1, 2, 3}));
    CHECK(hal.last()[5] == ST_BAD_ARGS);
    // bootloader
    feed(e, sysex(CMD_BOOTLOADER, {}));
    CHECK(hal.boot);
}

static void testMonitorAndIdentify() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    feed(e, sysex(CMD_MONITOR, {1}));
    hal.out.clear();
    e.padSample(4, 700, 0);
    e.tick(40);
    auto r = hal.last();
    CHECK(r[4] == EV_PRESSURE && r.size() == 6 + 32);
    CHECK((r[5 + 8] | r[5 + 9] << 7) == 700);
    feed(e, sysex(CMD_IDENTIFY, {1}));
    hal.out.clear();
    e.knobEvent(3, -1);
    CHECK(hal.last()[4] == EV_IDENTIFY && hal.last()[5] == 2 && hal.last()[6] == 3 && hal.last()[7] == 63);
    e.buttonEvent(2, true, 0);
    CHECK(hal.last()[4] == EV_IDENTIFY && hal.last()[5] == 1);
}

static void testProfileMenu() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    e.buttonEvent(1, true, 0);
    e.buttonEvent(2, true, 0);
    CHECK(e.menuOpen());
    uint32_t t = 0;
    hal.out.clear();
    hit(e, padAt(SIDE_RIGHT, 0, 2), 800, t);        // top row, third pad -> profile 3
    CHECK(e.device().active == 2);
    // The menu pad sends no Note On. Profile selection releases the two
    // momentary buttons using their old bindings before replacing the profile.
    CHECK(hal.out.size() == 3);
    for (int button = 1; button <= 2; ++button) {
        const auto x = e.profile(0).ctl[CTL_BUTTON0 + button];
        CHECK(hal.out[button - 1] == std::vector<uint8_t>({uint8_t(0x80 | x.channel), x.number, 0}));
    }
    CHECK(hal.last()[4] == EV_PROFILE);
    e.buttonEvent(2, false, 0);
    CHECK(!e.menuOpen());
}

static void testAftertouch() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    p.sens.atMode = AT_POLY;
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    hal.out.clear();
    uint32_t t = 0;
    for (int k = 0; k < 5; k++) { e.padSample(0, 400, t); t += 3; }
    for (int k = 0; k < 10; k++) { e.padSample(0, 400 + k * 50, t); t += 3; }
    bool sawAt = false;
    for (auto &m : hal.out) if ((m[0] & 0xF0) == 0xA0) sawAt = true;
    CHECK(sawAt);
    e.padSample(0, 0, t);
    CHECK((hal.out[hal.out.size() - 2][0] & 0xF0) == 0xA0 && hal.out[hal.out.size() - 2][2] == 0);
}


static void testScales() {
    const int lists[SCALE_COUNT][13] = {
        {0, 2, 4, 5, 7, 9, 11, -1}, {0, 2, 3, 5, 7, 8, 10, -1}, {0, 2, 3, 5, 7, 9, 10, -1}, {0, 1, 3, 5, 7, 8, 10, -1},
        {0, 2, 4, 6, 7, 9, 11, -1}, {0, 2, 4, 5, 7, 9, 10, -1}, {0, 1, 3, 5, 6, 8, 10, -1}, {0, 2, 3, 5, 7, 8, 11, -1},
        {0, 2, 4, 7, 9, -1}, {0, 3, 5, 7, 10, -1}, {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, -1},
    };
    for (int i = 0; i < SCALE_COUNT; i++) {
        uint16_t m = 0;
        for (int k = 0; lists[i][k] >= 0; k++) m |= (uint16_t)(1u << lists[i][k]);
        CHECK(SCALE_MASKS[i] == m);
    }
}

static void testKeysNotes() {
    Layer l = {LAYER_KEYS, 3, KEYS_CHROMATIC, 4, 5, 1, 0, 7};
    int kind;
    // C major, octave 3 (as JAMbo: 12 * (3 + 1) + 0 = 48): bottom-left = root
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 3, 3, 0, kind) == 48 && kind == 2);
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 3, 3, 1, kind) == 49 && kind == 0);    // C#: outside
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 3, 3, 2, kind) == 50 && kind == 1);    // D
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 3, 2, 0, kind) == 52 && kind == 1);    // next row: +4
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 3, 0, 0, kind) == 60 && kind == 2);    // top row: C again
    CHECK(keysNote(l, 2, SCALE_MASKS[0], 3, 3, 0, kind) == 48 && kind == 0);
    CHECK(keysNote(l, 2, SCALE_MASKS[1], 3, 3, 0, kind) == 48 && kind == 1);
    CHECK(keysNote(l, 2, SCALE_MASKS[0], 3, 3, 2, kind) == 50 && kind == 2);
    l.layout = KEYS_IN_KEY;
    // A minor, in key: A C... -> A3 (57) B C D / E F G A ...
    CHECK(keysNote(l, 9, SCALE_MASKS[1], 3, 3, 0, kind) == 57 && kind == 2);
    CHECK(keysNote(l, 9, SCALE_MASKS[1], 3, 3, 1, kind) == 59 && kind == 1);
    CHECK(keysNote(l, 9, SCALE_MASKS[1], 3, 3, 2, kind) == 60);
    CHECK(keysNote(l, 9, SCALE_MASKS[1], 3, 2, 3, kind) == 69 && kind == 2);    // degree 7: A an octave up
    CHECK(keysNote(l, 0, SCALE_MASKS[0], 7, 0, 3, kind) == -1 || kind >= 0);    // high octave: stays in range or -1
    l.layout = KEYS_CHROMATIC;
    l.rowStep = 12;
    CHECK(keysNote(l, 11, SCALE_MASKS[0], 7, 0, 3, kind) == 123);
    CHECK(keysNote(l, 11, SCALE_MASKS[0], 7, 3, 0, kind) == 84);
}

static void sideLeft(MockHal &hal) {
    // a stored LEFT device, so the engine starts with the LEFT defaults
    Device d;
    defaultDevice(d);
    d.side = SIDE_LEFT;
    uint8_t b[DEVICE_BYTES];
    serializeDevice(d, b);
    hal.store[STORE_DEVICE].assign(b, b + DEVICE_BYTES);
}

static void testLayersAndKeys() {
    MockHal hal;
    sideLeft(hal);
    Engine e(hal);
    e.begin(0);
    CHECK(e.layer() == 0);
    // the left unit's top button (slot 0) picks SEQ, slot 1 KEYS
    int keysBtn = buttonAt(SIDE_LEFT, 1);
    e.buttonEvent(keysBtn, true, 0);
    e.buttonEvent(keysBtn, false, 0);
    CHECK(e.layer() == 1);
    CHECK(hal.out.back()[4] == EV_LAYER && hal.out.back()[5] == 1);
    e.tick(0);
    CHECK(hal.led[keysBtn]);
    // the app sends A minor, octave 2
    feed(e, sysex(CMD_SET_SCALE, {9, (uint8_t)(SCALE_MASKS[1] & 0x7F), (uint8_t)(SCALE_MASKS[1] >> 7), 2}));
    CHECK(e.root() == 9 && e.scaleMask() == SCALE_MASKS[1] && e.octave() == 2);
    e.tick(0);
    int bl = padAt(SIDE_LEFT, 3, 0);                    // fixed C in the chromatic layout
    CHECK(hal.rgb[bl] == paletteRgb(1, 127));
    CHECK(hal.rgb[padAt(SIDE_LEFT, 3, 1)] == paletteRgb(1, DIM_LED));     // C#: outside, dim
    CHECK(hal.rgb[padAt(SIDE_LEFT, 1, 1)] == paletteRgb(5, 127));       // A: root
    hal.out.clear();
    uint32_t t = 0;
    for (int k = 0; k < 5; k++) { e.padSample(bl, 900, t); t += 3; }
    CHECK(hal.out[0][0] == 0x93 && hal.out[0][1] == 36);     // KEYS on channel 4: C2 = 36
    // octave changes while the pad is held: the note off still matches the note on
    feed(e, sysex(CMD_SET_SCALE, {9, (uint8_t)(SCALE_MASKS[1] & 0x7F), (uint8_t)(SCALE_MASKS[1] >> 7), 4}));
    e.padSample(bl, 0, t);
    CHECK(hal.out.back()[0] == 0x83 && hal.out.back()[1] == 36);
    // MUTE layer (slot 2): notes on channel 5
    e.buttonEvent(buttonAt(SIDE_LEFT, 2), true, 0);
    hal.out.clear();
    for (int k = 0; k < 5; k++) { e.padSample(bl, 900, t); t += 3; }
    CHECK(hal.out[0][0] == 0x94 && hal.out[0][1] == 36);
    // host feedback lights the MUTE layer's pad in red
    feed(e, {0x94, 37, 127});
    e.padSample(bl, 0, t);
    e.tick(0);
    CHECK(hal.rgb[padAt(SIDE_LEFT, 3, 1)] == paletteRgb(2, 127));
}

static void testRootPick(Side side) {
    MockHal hal;
    Device d;
    defaultDevice(d);
    d.side = side;
    uint8_t bytes[DEVICE_BYTES];
    serializeDevice(d, bytes);
    hal.store[STORE_DEVICE].assign(bytes, bytes + DEVICE_BYTES);
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    p.layer[1] = {LAYER_KEYS, 3, KEYS_CHROMATIC, 4, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + buttonAt(side, 1)] = {MSG_ACTION, 0, ACT_LAYER, MODE_TOGGLE, 1, 0, 0, 1};
    int b = buttonAt(side, 4);
    p.ctl[CTL_BUTTON0 + b] = Control{MSG_ACTION, 0, ACT_ROOT, 0, 0, 0, 0, 0};
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    e.buttonEvent(b, true, 0);
    CHECK(e.pickingRoot());
    e.tick(0);
    const auto checkPicker = [&](int selected, int count) {
        e.tick(0);
        for (int slot = 0; slot < PADS; ++slot) {
            const int pad = padAt(side, 3 - slot / 4, slot % 4);
            CHECK(hal.rgb[pad] == (slot >= count ? 0 : paletteRgb(slot == selected ? 5 : 1, 127)));
        }
    };
    checkPicker(0, 12);
    hal.out.clear();
    uint32_t t = 0;
    int g = padAt(side, 2, 3);                                    // second row from the bottom, last: 4 + 3 = G
    for (int k = 0; k < 5; k++) { e.padSample(g, 900, t); t += 3; }
    e.padSample(g, 0, t);
    CHECK(e.root() == 7);
    checkPicker(7, 12);
    CHECK(hal.out.size() == 1 && hal.out[0][4] == EV_ROOT && hal.out[0][5] == 7);   // no notes, the event
    e.buttonEvent(b, false, 0);
    CHECK(!e.pickingRoot());
    p.ctl[CTL_BUTTON0 + b].number = ACT_SCALE;
    setProfile(e, 0, p);
    e.buttonEvent(b, true, t);
    checkPicker(0, SCALE_COUNT);
    hit(e, padAt(side, 1, 2), 900, t); // Chromatic (slot 10)
    CHECK(e.scaleMask() == SCALE_MASKS[10]);
    checkPicker(10, SCALE_COUNT);
    e.buttonEvent(b, false, t);
    // The chromatic keyboard still starts on C when the root moves to G
    e.buttonEvent(buttonAt(side, 1), true, 0);
    hal.out.clear();
    int bl = padAt(side, 3, 0);
    for (int k = 0; k < 5; k++) { e.padSample(bl, 900, t); t += 3; }
    CHECK(hal.out[0][0] == 0x93 && hal.out[0][1] == 12 * 4);
}

static void testBluetoothAndProfileButtons() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    CHECK(hal.bt == 1);                                         // on by default
    Profile p = e.activeProfile();
    p.ctl[CTL_BUTTON0 + 0] = Control{MSG_ACTION, 0, ACT_BLUETOOTH, 0, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 1] = Control{MSG_ACTION, 0, ACT_PROFILE, 0, 2, 0, 0, 0};
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    e.tick(0);
    CHECK(hal.led[0]);                                          // BT on: lit
    e.buttonEvent(0, true, 0);
    e.buttonEvent(0, false, 0);
    CHECK(hal.bt == 0 && e.device().ble == 0);
    e.tick(0);
    CHECK(!hal.led[0]);
    e.buttonEvent(1, true, 0);                                  // profile 3
    CHECK(e.device().active == 2);
    feed(e, sysex(CMD_SET_BLUETOOTH, {1}));
    CHECK(hal.bt == 1);
    Engine e2(hal);
    e2.begin(0);
    CHECK(e2.device().ble == 1 && e2.device().active == 2);
}

static void testPortsDoNotMix() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    hal.out.clear();
    // a settings SysEx over Bluetooth, with USB notes arriving in the middle of it
    auto m = sysex(CMD_HELLO, {});
    for (size_t i = 0; i < m.size(); i++) {
        e.midiIn(m[i], Engine::PORT_BLE_CFG);
        if (i == 2) for (uint8_t b : {0x92, 37, 127}) e.midiIn(b, Engine::PORT_USB);
    }
    CHECK(!hal.out.empty() && hal.out.back()[4] == (CMD_HELLO | REPLY));
    // the settings service does not go to MIDI OUT
    hal.din.clear();
    for (uint8_t b : {0xF8, 0xFA}) e.midiIn(b, Engine::PORT_BLE_CFG);
    CHECK(hal.din.empty());
    for (uint8_t b : {0xF8}) e.midiIn(b, Engine::PORT_BLE_MIDI);
    CHECK(hal.din.size() == 1);
}

static void testScalePick() {
    MockHal hal;
    sideLeft(hal);
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    int sb = buttonAt(SIDE_LEFT, 5), rb = buttonAt(SIDE_LEFT, 4);
    p.ctl[CTL_BUTTON0 + sb] = Control{MSG_ACTION, 0, ACT_SCALE, 0, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + rb] = Control{MSG_ACTION, 0, ACT_ROOT, 0, 0, 0, 0, 0};
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    e.buttonEvent(sb, true, 0);
    CHECK(e.pickingScale() && !e.pickingRoot());
    e.tick(0);
    CHECK(hal.rgb[padAt(SIDE_LEFT, 3, 0)] == paletteRgb(5, 127));      // Major (scale 0): current
    CHECK(hal.rgb[padAt(SIDE_LEFT, 1, 3)] == 0);                       // slot 11: no scale
    hal.out.clear();
    uint32_t t = 0;
    int minor = padAt(SIDE_LEFT, 3, 1);                                // slot 1: Minor
    for (int k = 0; k < 5; k++) { e.padSample(minor, 900, t); t += 3; }
    e.padSample(minor, 0, t);
    CHECK(e.scaleMask() == SCALE_MASKS[1]);
    CHECK(hal.out.size() == 1 && hal.out[0][4] == EV_SCALE && hal.out[0][5] == 1);
    e.buttonEvent(sb, false, 0);
    CHECK(!e.pickingScale());
}

static void testFollowHostOff() {
    MockHal hal;
    sideLeft(hal);
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    p.keys.followHost = 0;
    p.keys.root = 2;
    uint8_t raw[PROFILE_BYTES], packed[2000];
    serializeProfile(p, raw);
    size_t n = pack7(raw, PROFILE_BYTES, packed);
    std::vector<uint8_t> pl = {0};
    pl.insert(pl.end(), packed, packed + n);
    feed(e, sysex(CMD_SET_PROFILE, pl));
    CHECK(hal.last()[5] == ST_OK);
    feed(e, sysex(CMD_SET_SCALE, {9, 0x7F, 0x1F, 2}));
    CHECK(e.root() == 2);
}

static void testThru() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    CHECK(e.device().thru == THRU_CLOCK);
    feed(e, {0xFA, 0xF8, 0xF8, 0xFE, 0x90, 60, 100, 0xFC});
    CHECK((hal.din == std::vector<uint8_t>{0xFA, 0xF8, 0xF8, 0xFC}));
    hal.din.clear();
    feed(e, sysex(CMD_SET_MIDI_OUT, {THRU_ALL, 1}));
    CHECK(hal.last()[5] == ST_OK);
    feed(e, {0x90, 60, 100, 0xF8, 61, 0});              // running status with a clock in between
    CHECK((hal.din == std::vector<uint8_t>{0x90, 60, 100, 0xF8, 0x90, 61, 0}));
    hal.din.clear();
    feed(e, sysex(CMD_HELLO, {}));                      // our own SysEx does not go out
    CHECK(hal.din.empty());
    feed(e, {0xF0, 0x41, 0x10, 0xF7});                  // someone else's does
    CHECK(hal.din.size() == 4);
    hal.din.clear();
    e.knobEvent(0, 1);                                  // the controls' own messages too
    CHECK(hal.din.size() == 3 && (hal.din[0] & 0xF0) == 0xB0);
    Engine e2(hal);
    e2.begin(0);
    CHECK(e2.device().thru == THRU_ALL && e2.device().controlsOut == 1);
}

static void testDinOut() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    const std::vector<uint8_t> midi = {0x90, 0x3C, 0x64, 0xB0, 0x07, 0x7F};
    uint8_t packed[16];
    size_t k = pack7(midi.data(), midi.size(), packed);
    std::vector<uint8_t> data(packed, packed + k);
    for (uint8_t mode : {THRU_OFF, THRU_CLOCK, THRU_ALL}) {
        feed(e, sysex(CMD_SET_MIDI_OUT, {mode, 0}));
        hal.din.clear();
        size_t replies = hal.out.size();
        feed(e, sysex(CMD_DIN_OUT, data));
        CHECK(hal.din == midi);                          // exactly these bytes, in any mode
        CHECK(hal.out.size() == replies);               // no reply
    }
    hal.din.clear();
    feed(e, sysex(CMD_DIN_OUT, {}));                    // empty
    CHECK(hal.din.empty());
    feed(e, sysex(CMD_DIN_OUT, {0x00}));                // a high-bit byte with no data
    CHECK(hal.din.empty());
    feed(e, sysex(CMD_DIN_OUT, {0x04, 0x10, 0x20}));    // high bit for a byte that is not there
    CHECK(hal.din.empty());
    const uint8_t seven[7] = {0x90, 0x3C, 0x64, 0x80, 0x3C, 0x00, 0xF8};
    k = pack7(seven, 7, packed);                        // a whole group of 7, then a lone high-bit byte
    std::vector<uint8_t> tail(packed, packed + k);
    CHECK(tail.size() == 8);
    feed(e, sysex(CMD_DIN_OUT, tail));                  // the whole group alone goes out
    CHECK((hal.din == std::vector<uint8_t>(seven, seven + 7)));
    hal.din.clear();
    tail.push_back(0x00);
    feed(e, sysex(CMD_DIN_OUT, tail));
    CHECK(hal.din.empty());
}

static void testExclusiveMidiOut() {
    MockHal hal;
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    p.startLayer = 0;
    p.layer[0].type = LAYER_CUSTOM;
    p.ctl[0] = {MSG_NOTE, 0, 60, MODE_MOMENTARY, 0, 0, 0, 0};
    setProfile(e, e.device().active, p);
    uint32_t now = 0;
    auto direct = [&](std::vector<uint8_t> bytes) {
        uint8_t packed[16];
        const size_t size = pack7(bytes.data(), bytes.size(), packed);
        feed(e, sysex(CMD_DIN_OUT, {packed, packed + size}), Engine::PORT_BLE_MIDI);
    };
    for (Engine::Port port : {Engine::PORT_USB, Engine::PORT_BLE_MIDI}) {
        hal.din.clear();
        feed(e, sysex(CMD_SET_MIDI_OUT, {THRU_CLOCK_ONLY, 1}), port);
        feed(e, {0xFA, 0xF8, 0xFB, 0xFC, 0xFE, 0x90, 60, 127, 0xB0, 1, 100}, port);
        e.knobEvent(0, 1);
        hit(e, 0, 900, now);
        direct({0x90, 60, 127});
        CHECK(hal.din == std::vector<uint8_t>({0xFA, 0xF8, 0xFB, 0xFC}));

        hal.din.clear();
        feed(e, sysex(CMD_SET_MIDI_OUT, {THRU_NOTES, 1}), port);
        feed(e, {0xFA, 0xF8, 0xFC, 0x90, 60, 127}, port); // ordinary feedback messages stay in the pad
        direct({0xB0, 1, 100});
        direct({0x90, 60, 127, 0xF8});
        direct({0x90, 0x80, 127});
        e.knobEvent(0, 1);
        CHECK(hal.din.empty());
        const std::vector<uint8_t> notes = {0x90, 60, 127, 0x80, 60, 0};
        direct({0x90, 60, 127});
        direct({0x80, 60, 0});
        CHECK(hal.din == notes);
        hal.din.clear();
        hit(e, 0, 900, now);
        CHECK(hal.din.size() == 6 && hal.din[0] == 0x90 && hal.din[3] == 0x80);
        Engine restarted(hal);
        restarted.begin(now);
        CHECK(restarted.device().thru == THRU_NOTES && restarted.device().controlsOut);
    }
}

static void writeVectors(const char *path) {
    FILE *f = std::fopen(path, "w");
    if (!f) { std::printf("cannot write %s\n", path); failures++; return; }
    std::fprintf(f, "{\n  \"profileBytes\": %d,\n", PROFILE_BYTES);
    for (int s = 0; s < 2; s++) {
        Profile p;
        defaultProfile(p, (Side)s);
        uint8_t buf[PROFILE_BYTES];
        serializeProfile(p, buf);
        std::fprintf(f, "  \"default%s\": [", s ? "Left" : "Right");
        for (int i = 0; i < PROFILE_BYTES; i++) std::fprintf(f, "%s%d", i ? "," : "", buf[i]);
        std::fprintf(f, "],\n");
    }
    Profile p;
    defaultProfile(p, SIDE_RIGHT);
    Sensitivity s = p.sens;
    s.velMin = 10; s.velMax = 120; s.fixedVelocity = 77;
    const uint8_t custom[5] = {0, 90, 100, 110, 127};
    memcpy(s.custom, custom, 5);
    std::fprintf(f, "  \"lutSens\": {\"velMin\": 10, \"velMax\": 120, \"fixedVelocity\": 77, \"custom\": [0,90,100,110,127]},\n");
    std::fprintf(f, "  \"luts\": [\n");
    for (int c = 0; c < CURVE_COUNT; c++) {
        s.curve = (uint8_t)c;
        uint8_t lut[128];
        buildVelocityLut(s, lut);
        std::fprintf(f, "    [");
        for (int i = 0; i < 128; i++) std::fprintf(f, "%s%d", i ? "," : "", lut[i]);
        std::fprintf(f, "]%s\n", c + 1 < CURVE_COUNT ? "," : "");
    }
    std::fprintf(f, "  ],\n  \"keys\": [");
    // [layout, rowStep, root, scale, octave, row, col] -> note, kind
    bool first = true;
    for (int layout = 0; layout < 2; layout++)
        for (int sc = 0; sc < SCALE_COUNT; sc += 3)
            for (int pad = 0; pad < PADS; pad += 5) {
                Layer l = {LAYER_KEYS, 0, (uint8_t)layout, (uint8_t)(layout ? 3 : 5), 0, 0, 0, 0};
                int row = pad / 4, col = pad % 4, kind;
                int note = keysNote(l, 7, SCALE_MASKS[sc], 2, row, col, kind);
                std::fprintf(f, "%s[%d,%d,7,%d,2,%d,%d,%d,%d]", first ? "" : ",", layout, l.rowStep, sc, row, col, note, kind);
                first = false;
            }
    std::fprintf(f, "]\n}\n");
    std::fclose(f);
}

static void testProjectPadModes(Side side) {
    MockHal hal;
    Device dev;
    defaultDevice(dev);
    dev.side = side;
    uint8_t bytes[DEVICE_BYTES];
    serializeDevice(dev, bytes);
    hal.store[STORE_DEVICE].assign(bytes, bytes + DEVICE_BYTES);
    Engine e(hal);
    e.begin(0);
    uint32_t now = 0;
    Profile p = e.activeProfile();
    for (int k = 0; k < KNOBS; ++k)
        CHECK(p.ctl[CTL_KNOB0 + k].channel == (side == SIDE_RIGHT));
    p.ctl[CTL_KNOB0].channel = 10;
    p.layer[0].pressedColor = 0x80;
    p.layer[0].scaleColor = 7;
    p.layer[0].outColor = 112;
    const uint8_t seq = 0xb7;
    const uint8_t mute = side == SIDE_LEFT ? 0xbb : 0xbe;
    const uint8_t tracks = mute + 1;
    p.ctl[CTL_BUTTON0 + 3] = {MSG_ACTION, 0, ACT_SEQ, MODE_TOGGLE, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 4] = {MSG_ACTION, 0, ACT_MUTE, MODE_MOMENTARY, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 5] = {MSG_ACTION, 0, ACT_TRACKS, MODE_TOGGLE, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 6] = {MSG_ACTION, 0, ACT_KEYS, MODE_MOMENTARY, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 7] = {MSG_ACTION, 0, ACT_OCT_UP, MODE_MOMENTARY, 0, 0, 0, 0};
    const int first = padAt(side, 0, 0), second = padAt(side, 0, 1);
    const int third = padAt(side, 0, 2), fourth = padAt(side, 0, 3);
    const int last = padAt(side, 3, 3);
    p.ctl[first].a = 34; // bright red
    p.ctl[second].a = 18; // legacy dim red, now migrated to saturated red
    p.ctl[third].a = 0;
    setProfile(e, 0, p);
    feed(e, sysex(CMD_SAVE, {}));
    e.tick(++now);
    CHECK(hal.rgb[first] == 0xff0000 && hal.rgb[second] == 0xff0000 && hal.rgb[third] == 0);

    const auto button = [&](int id, bool down) { e.buttonEvent(id, down, ++now); e.tick(now); };
    const auto tap = [&](int id) { button(id, true); button(id, false); };
    const auto project = [&](std::vector<uint8_t> data, Engine::Port port) {
        feed(e, sysex(CMD_PROJECT, data), port);
        e.tick(++now);
    };
    tap(3);
    hit(e, second, 900, now);
    CHECK(hal.out[hal.out.size() - 2] == std::vector<uint8_t>({seq, 113, 127}));
    CHECK(hal.last() == std::vector<uint8_t>({seq, 113, 0}));
    feed(e, {0xb6, 113, 127}, Engine::PORT_USB); // wrong channel
    feed(e, {seq, 111, 127}, Engine::PORT_USB);  // outside the 16-CC range
    feed(e, {0x97, 113, 127}, Engine::PORT_USB); // note is not CC feedback
    e.tick(++now);
    CHECK(hal.rgb[second] == 0);
    feed(e, {seq, 113, 127}, Engine::PORT_USB);
    e.tick(++now);
    CHECK(hal.rgb[second] == 0); // CC cannot establish a project snapshot.
    feed(e, {seq, 113, 0}, Engine::PORT_BLE_MIDI);
    e.tick(++now);
    CHECK(hal.rgb[second] == 0);
    project({3, 1, 4, 0, 0, 0, 4, 2, 0, 0}, Engine::PORT_BLE_MIDI);
    CHECK(hal.rgb[first] == 0xffc000 && hal.rgb[second] == 0xffffff);
    CHECK(hal.rgb[third] != 0 && hal.rgb[last] == 0);
    project({3, 1, 4, 0, 0, 1, 4, 2, 0, 0}, Engine::PORT_USB);
    CHECK(hal.rgb[first] == paletteRgb(1, 4) && hal.rgb[second] == 0xffc000);
    feed(e, sysex(CMD_SOLO, {1, 2, 0, 0}), Engine::PORT_USB);
    CHECK(hal.last() == sysex(EV_MUTE_MODE, {0}));
    button(4, true);
    CHECK(hal.last() == sysex(EV_MUTE_MODE, {1}));
    CHECK(hal.rgb[first] == 0x100900 && hal.rgb[second] == 0x604000);
    feed(e, sysex(CMD_SOLO, {0, 2, 0, 0}), Engine::PORT_USB);
    e.tick(++now);
    CHECK(hal.rgb[first] == 0x180000 && hal.rgb[third] == 0xFF0000);
    button(4, false);
    CHECK(hal.last() == sysex(EV_MUTE_MODE, {0}));
    hal.out.clear();
    hit(e, second, 900, now, 400);
    CHECK(hal.out.size() == 2 && hal.out.front() == std::vector<uint8_t>({seq, 113, 127}));
    hal.out.clear();
    e.padSample(first, 900, now);
    now += 20;
    e.padSample(first, 900, now);
    hit(e, fourth, 900, now);
    hit(e, fourth, 900, now);
    e.padSample(first, 0, ++now);
    CHECK(hal.out.size() == 5 && hal.last() == sysex(EV_LENGTH, {4}));
    CHECK(hal.out[0] == std::vector<uint8_t>({seq, 112, 127}));
    CHECK(hal.out[1] == std::vector<uint8_t>({seq, 115, 127}));
    CHECK(hal.out[2] == std::vector<uint8_t>({seq, 115, 0}));
    CHECK(hal.out[3] == std::vector<uint8_t>({seq, 112, 1}));

    button(4, true);
    CHECK(hal.rgb[third] == 0xff0000 && hal.rgb[first] == paletteRgb(2, DIM_LED));
    CHECK(hal.rgb[fourth] == 0);
    hal.out.clear();
    hit(e, fourth, 900, now);
    CHECK(hal.out.empty());
    hit(e, third, 900, now);
    CHECK(hal.out.front() == std::vector<uint8_t>({mute, 38, 127}));
    project({4, 0, 1, 0, 0, 127, 3, 1, 0, 0}, Engine::PORT_BLE_MIDI);
    CHECK(hal.rgb[fourth] == paletteRgb(2, DIM_LED) && hal.rgb[first] == 0xff0000);
    button(4, false);
    CHECK(hal.rgb[first] == 0xffffff && hal.rgb[fourth] == 0);

    tap(5);
    CHECK(hal.rgb[first] == 0xffc000 && hal.rgb[fourth] == paletteRgb(1, DIM_LED));
    project({2, 1, 0, 0, 0, 127, 0, 0, 0, 0}, Engine::PORT_USB);
    CHECK(hal.rgb[first] == paletteRgb(1, DIM_LED) && hal.rgb[second] == 0xffc000 && !hal.rgb[third]);
    for (const Engine::Port port : {Engine::PORT_USB, Engine::PORT_BLE_MIDI}) {
        project({2, 1, 0, 0, 0, 127, 0, 0, 0, 0, 5, 7, 0, 0}, port);
        CHECK(hal.rgb[first] == 0x363636 && hal.rgb[second] == 0xffff30 && !hal.rgb[third]);
        project({2, 1, 0, 0, 0, 127, 0, 0, 0, 0, 5, 0, 0, 0}, port);
        CHECK(hal.rgb[first] == paletteRgb(1, DIM_LED) && hal.rgb[second] == 0xffc000);
        project({2, 1, 0, 0, 0, 127, 0, 0, 0, 0, 5, 3, 0, 0}, port);
        project({2, 1, 0, 0, 0, 127, 0, 0, 0, 0, 5}, port);
        CHECK(hal.rgb[first] == paletteRgb(1, DIM_LED) && hal.rgb[second] == 0xffc000);
    }

    hal.out.clear();
    hit(e, second, 900, now);
    CHECK(hal.out.front() == std::vector<uint8_t>({tracks, 37, 127}));
    tap(5);
    CHECK(hal.rgb[first] == 0); // previous Sequencer mode, new project's length is zero
    tap(3);
    CHECK(hal.rgb[first] == 0xff0000);
    feed(e, {0x81, 37, 0}); // ordinary bank feedback remains independent of project state

    const int key0 = padAt(side, 3, 0), key1 = padAt(side, 3, 1);
    button(6, true);
    CHECK(hal.rgb[key0] == paletteRgb(5, 127) && hal.rgb[key1] == paletteRgb(1, DIM_LED));
    hal.out.clear();
    e.padSample(key1, 900, now);
    now += 20;
    e.padSample(key1, 900, now);
    e.tick(now);
    CHECK(hal.rgb[key1] == 0xffc000 && (hal.last()[0] & 0xf0) == 0x90 && hal.last()[1] == 49);
    button(6, false);
    CHECK(hal.rgb[key1] == 0 && (hal.last()[0] & 0xf0) == 0x80 && hal.last()[1] == 49);
    e.padSample(key1, 0, ++now);
    tap(7);
    CHECK(e.octave() == 4 && hal.last() == sysex(EV_OCTAVE, {4}));
    tap(5);
    project({1, 0, 0, 0, 0, 127, 0, 0, 0, 0}, Engine::PORT_BLE_MIDI);
    // Same frames as ControllerTests.testProjectSnapshotAndControlEvents.
    const std::vector<uint8_t> sixteen = {0xf0, 0x7d, 0x4a, 0x50, 0x13, 16, 14, 0, 0, 1, 1, 2, 2, 0, 0, 0xf7};
    const std::vector<uint8_t> fourteen = {0xf0, 0x7d, 0x4a, 0x50, 0x13, 14, 13, 0, 64, 0, 127, 2, 2, 0, 0, 0xf7};
    const int penultimate = padAt(side, 3, 2);
    for (auto port : {Engine::PORT_BLE_MIDI, Engine::PORT_USB}) {
        hal.out.clear();
        feed(e, sixteen, port);
        e.tick(++now);
        CHECK(hal.out.empty() && hal.rgb[penultimate] == 0xffc000 && hal.rgb[last] != 0);
        feed(e, fourteen, port);
        e.tick(++now);
        CHECK(hal.out.empty() && !hal.rgb[penultimate] && !hal.rgb[last]);
    }
    project({1, 0, 0, 0, 0, 127, 0, 0, 0, 0}, Engine::PORT_BLE_MIDI);
    CHECK(hal.rgb[first] == 0xffc000);
    e.midiReset(Engine::PORT_BLE_MIDI);
    e.tick(++now);
    CHECK(hal.rgb[first] == 0 && hal.rgb[second] == 0);
    hal.out.clear();
    hit(e, first, 900, now);
    CHECK(hal.out.size() == 2 && hal.out.front() == std::vector<uint8_t>({tracks, 36, 127}));

    tap(5); // leave Tracks
    for (const uint8_t mode : {ACT_SEQ, ACT_MUTE, ACT_TRACKS}) {
        const int b = 3 + mode - ACT_SEQ;
        button(b, true);
        const unsigned cc = mode == ACT_SEQ ? 112 : 36;
        const unsigned status = mode == ACT_SEQ ? seq : mode == ACT_MUTE ? mute : tracks;
        project({16, 4, 16, 0, 0, 4, 16, 16, 0, 0, 5}, Engine::PORT_BLE_MIDI);
        for (int slot = 0; slot < PADS; ++slot) {
            const int pad = padAt(side, slot / 4, slot % 4);
            hal.out.clear();
            hit(e, pad, 900, now);
            CHECK(hal.out.size() == 2);
            CHECK(hal.out.front() == std::vector<uint8_t>({uint8_t(status), uint8_t(cc + slot), 127}));
            CHECK(hal.last() == std::vector<uint8_t>({uint8_t(status), uint8_t(cc + slot), 0}));
        }
        if (mode == ACT_SEQ) {
            const int target = padAt(side, 2, 3); // 12
            hal.out.clear();
            e.padSample(first, 900, ++now);
            hit(e, target, 900, now);
            hit(e, target, 900, now);
            e.padSample(first, 0, ++now);
            CHECK(hal.out.size() == 5 && hal.last() == sysex(EV_LENGTH, {12, 5}));
            project({16, 4, 16, 0, 0, 4, 16, 1, 0, 0, 5}, Engine::PORT_BLE_MIDI);
            hal.out.clear();
            e.padSample(first, 900, ++now);
            hit(e, target, 900, now);
            CHECK(hal.out.size() == 3 && hal.out[1] == std::vector<uint8_t>({seq, 123, 127}));
            CHECK(hal.last() == std::vector<uint8_t>({seq, 123, 0}));
            hit(e, target, 900, now);
            e.padSample(first, 0, ++now);
            CHECK(hal.out.size() == 5 && hal.out[3] == std::vector<uint8_t>({seq, 112, 1}));
            CHECK(hal.last() == sysex(EV_LENGTH, {12, 5}));
            hal.out.clear();
            e.padSample(first, 900, ++now);
            project({16, 4, 16, 0, 0, 4, 16, 16, 0, 0, 6}, Engine::PORT_BLE_MIDI);
            hit(e, target, 900, now);
            hit(e, target, 900, now);
            e.padSample(first, 0, ++now);
            CHECK(hal.out.size() == 2 && hal.last() == std::vector<uint8_t>({seq, 112, 1}));
        }
        button(b, false);
        if (mode != ACT_MUTE) tap(b);
    }

    Engine restarted(hal);
    restarted.begin(now);
    CHECK(specialMapping(restarted.activeProfile(), side, ACT_SEQ) == 0x0770);
    CHECK(restarted.activeProfile().ctl[CTL_KNOB0].channel == 10);
    CHECK(restarted.activeProfile().ctl[first].a == 34);
}

static void testSavedPadActions(Side side) {
    for (const uint8_t action : {ACT_LAYER, ACT_KEYS, ACT_SEQ, ACT_MUTE, ACT_TRACKS}) {
        for (const uint8_t mode : {MODE_MOMENTARY, MODE_TOGGLE}) {
            MockHal hal;
            Device dev;
            defaultDevice(dev);
            dev.side = side;
            uint8_t data[DEVICE_BYTES];
            serializeDevice(dev, data);
            hal.store[STORE_DEVICE].assign(data, data + DEVICE_BYTES);
            Engine e(hal);
            e.begin(0);
            uint32_t now = 0;
            const int pad = padAt(side, 3, 0);
            Profile p = e.activeProfile();
            p.layer[0].type = p.layer[1].type = LAYER_CUSTOM;
            p.ctl[pad] = {MSG_NOTE, 7, 79, MODE_MOMENTARY, 34, 33, 33, 0};
            p.ctl[PADS + pad] = {MSG_NOTE, 8, 80, MODE_MOMENTARY, 35, 33, 33, 0};
            p.ctl[CTL_BUTTON0 + 3] = {MSG_ACTION, 0, action, mode, 1, 0, 0, 1};
            const auto verify = [&](Engine &engine) {
                const auto &x = engine.activeProfile().ctl[CTL_BUTTON0 + 3];
                CHECK(x.type == MSG_ACTION && x.number == action && x.mode == mode);
                engine.buttonEvent(3, true, ++now);
                engine.tick(now);
                CHECK(hal.led[3]);
                if (action == ACT_KEYS) CHECK(hal.rgb[pad] == paletteRgb(5, 127));
                else if (action == ACT_LAYER) CHECK(hal.rgb[pad] == 0xff4000);
                else CHECK(hal.rgb[pad] == 0);
                // Saving an unrelated live edit must preserve the active mode.
                Profile changed = engine.activeProfile();
                changed.ctl[CTL_KNOB0].number ^= 1;
                setProfile(engine, 0, changed);
                feed(engine, sysex(CMD_SAVE, {}));
                if (mode == MODE_TOGGLE) engine.buttonEvent(3, false, ++now);
                hal.out.clear();
                hit(engine, pad, 900, now);
                const int ch = action == ACT_LAYER ? 8 : action == ACT_KEYS ?
                    engine.activeProfile().layer[0].channel : (side == SIDE_LEFT ? 10 : 13) + action - ACT_SEQ;
                const int note = action == ACT_LAYER ? 80 : action == ACT_KEYS ? 48 : 48;
                CHECK(hal.out.size() == 2 && hal.out.front()[0] == ((action >= ACT_SEQ ? 0xb0 : 0x90) | ch) && hal.out.front()[1] == note);
                engine.buttonEvent(3, mode == MODE_TOGGLE, ++now);
                if (mode == MODE_TOGGLE) engine.buttonEvent(3, false, ++now);
                engine.tick(now);
                CHECK(!hal.led[3] && hal.rgb[pad] == 0xff0000);
                hal.out.clear();
                hit(engine, pad, 900, now);
                CHECK(hal.out.size() == 2 && hal.out.front()[0] == 0x97 && hal.out.front()[1] == 79);
            };
            setProfile(e, 0, p);
            verify(e);
            Engine restarted(hal);
            restarted.begin(now);
            verify(restarted);
        }
    }
}

static void testSwitchPadActions(Side side) {
    MockHal hal;
    Device dev;
    defaultDevice(dev);
    dev.side = side;
    uint8_t bytes[DEVICE_BYTES];
    serializeDevice(dev, bytes);
    hal.store[STORE_DEVICE].assign(bytes, bytes + DEVICE_BYTES);
    Engine e(hal);
    e.begin(0);
    Profile p = e.activeProfile();
    for (int l = 0; l <= 2; ++l) p.layer[l].type = LAYER_CUSTOM;
    const int pad = padAt(side, 0, 0);
    p.ctl[pad] = {MSG_CC, 3, 73, MODE_MOMENTARY, 0, 0, 0, 0}; // custom mapping
    p.ctl[CTL_BUTTON0 + 3] = {MSG_ACTION, 0, ACT_SEQ, MODE_TOGGLE, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 4] = {MSG_ACTION, 0, ACT_MUTE, MODE_MOMENTARY, 0, 0, 0, 0};
    p.ctl[CTL_BUTTON0 + 5] = {MSG_ACTION, 0, ACT_LAYER, MODE_SWITCH, 1, 0, 0, 1};
    p.ctl[CTL_BUTTON0 + 6] = {MSG_ACTION, 0, ACT_LAYER, MODE_SWITCH, 2, 0, 0, 1};
    p.ctl[CTL_BUTTON0 + 7] = {MSG_CC, 3, 74, MODE_MOMENTARY, 0, 0, 0, 0};
    setProfile(e, 0, p);
    feed(e, sysex(CMD_SAVE, {}));
    Engine restarted(hal);
    restarted.begin(0);
    CHECK(restarted.activeProfile().ctl[CTL_BUTTON0 + 5].mode == MODE_SWITCH);
    CHECK(restarted.activeProfile().ctl[CTL_BUTTON0 + 6].mode == MODE_SWITCH);
    uint32_t now = 0;
    const auto button = [&](int id, bool down) { restarted.buttonEvent(id, down, ++now); restarted.tick(now); };
    const auto tap = [&](int id) { button(id, true); button(id, false); };
    tap(3);
    button(3, true);
    button(3, true); // duplicate scan must not re-latch
    button(3, false);
    CHECK(!hal.led[3] && restarted.layer() == 0);
    hal.out.clear();
    hit(restarted, pad, 900, now);
    CHECK(hal.out.size() == 2 && hal.out.front()[0] == 0xb3 && hal.out.front()[1] == 73);
    button(7, true); // unrelated held MIDI control stays active across mode changes
    tap(3);
    CHECK(hal.led[3]);
    tap(5);
    CHECK(!hal.led[3] && hal.led[5] && restarted.layer() == 1);
    tap(5);
    CHECK(hal.led[5] && restarted.layer() == 1);
    button(4, true);
    CHECK(hal.led[4]);
    button(4, false);
    CHECK(hal.led[5] && restarted.layer() == 1);
    button(4, true);
    tap(6);
    button(4, false);
    CHECK(hal.led[6] && !hal.led[5] && restarted.layer() == 2);
    tap(3);
    CHECK(hal.led[3]);
    tap(3);
    CHECK(hal.led[6] && !hal.led[5] && restarted.layer() == 2);
    button(7, false);
    CHECK(hal.last() == std::vector<uint8_t>({0xb3, 74, 0}));
}

static void testOffLeds(Side side) {
    MockHal hal;
    Device dev;
    defaultDevice(dev);
    dev.side = side;
    uint8_t data[DEVICE_BYTES];
    serializeDevice(dev, data);
    hal.store[STORE_DEVICE].assign(data, data + DEVICE_BYTES);
    Engine e(hal);
    e.begin(0);
    uint32_t now = 0;
    Profile p = e.activeProfile();
    p.layer[0].type = LAYER_CUSTOM;
    for (int pad = 0; pad < PADS; ++pad)
        p.ctl[pad] = {MSG_NOTE, 6, (uint8_t)(36 + pad), MODE_MOMENTARY, 0, 0, 0, 0};
    for (int b = 1; b < BUTTONS; ++b)
        p.ctl[CTL_BUTTON0 + b] = {MSG_CC, 6, (uint8_t)b, MODE_MOMENTARY, 0, 0, 0, 12};

    const auto verify = [&](Engine &engine) {
        engine.tick(++now);
        for (int pad = 0; pad < PADS; ++pad) {
            const uint8_t note = 36 + pad;
            CHECK(hal.rgb[pad] == 0);
            feed(engine, {0x96, note, 127}, Engine::PORT_BLE_MIDI);
            engine.tick(++now);
            CHECK(hal.rgb[pad] == 0);
            feed(engine, sysex(CMD_SET_RGB, {(uint8_t)pad, 127, 127, 127}));
            engine.tick(++now);
            CHECK(hal.rgb[pad] == 0);
            engine.padSample(pad, 900, now);
            now += 20;
            engine.padSample(pad, 900, now);
            engine.tick(now);
            CHECK(hal.rgb[pad] == 0);
            engine.padSample(pad, 0, ++now);
            feed(engine, {0x86, note, 0});
        }
        feed(engine, sysex(CMD_SET_RGB, {127, 0, 0, 0}));
        for (int b = 1; b < BUTTONS; ++b) {
            CHECK(!hal.led[b]);
            engine.buttonEvent(b, true, ++now);
            engine.tick(now);
            CHECK(!hal.led[b]);
            engine.buttonEvent(b, false, ++now);
            feed(engine, {0xb6, (uint8_t)b, 127}, Engine::PORT_BLE_MIDI);
            engine.tick(++now);
            CHECK(!hal.led[b]);
            feed(engine, {0xb6, (uint8_t)b, 0});
        }
    };

    setProfile(e, 0, p);
    verify(e);
    feed(e, sysex(CMD_SAVE, {}));
    Engine restarted(hal);
    restarted.begin(now);
    verify(restarted);

    // Feedback can light a pad again when that state has a colour.
    p.ctl[0].c = 33;
    p.ctl[0].a = 34;
    p.ctl[0].b = 33;
    setProfile(restarted, 0, p);
    feed(restarted, sysex(CMD_SET_RGB, {0, 127, 0, 0}));
    restarted.tick(++now);
    CHECK(hal.rgb[0] == 0xff0000);
    restarted.padSample(0, 900, now);
    now += 20;
    restarted.padSample(0, 900, now);
    restarted.tick(now);
    CHECK(hal.rgb[0] == 0xffffff);
    p.ctl[0].b = 0;
    setProfile(restarted, 0, p);
    restarted.tick(++now);
    CHECK(hal.rgb[0] == 0); // keep the physical press state while editing its colour
    restarted.padSample(0, 0, ++now);
    restarted.tick(now);
    CHECK(hal.rgb[0] == 0xff0000);
    feed(restarted, sysex(CMD_SET_RGB, {127, 0, 0, 0}));
    restarted.tick(++now);
    CHECK(hal.rgb[0] == 0xff0000);
}

int main(int argc, char **argv) {
    testPacking();
    testProfileRoundTrip();
    testGeometry();
    testDefaults();
    testVelocity();
    testCurves();
    testGain();
    testKnobs();
    testButtonsAndToggle();
    testFeedbackLeds();
    testLiveProfileAndMidiState();
    testSysex();
    testMonitorAndIdentify();
    testProfileMenu();
    testAftertouch();
    testScales();
    testKeysNotes();
    testLayersAndKeys();
    testProjectPadModes(SIDE_LEFT);
    testProjectPadModes(SIDE_RIGHT);
    testSavedPadActions(SIDE_LEFT);
    testSavedPadActions(SIDE_RIGHT);
    testSwitchPadActions(SIDE_LEFT);
    testSwitchPadActions(SIDE_RIGHT);
    testOffLeds(SIDE_LEFT);
    testOffLeds(SIDE_RIGHT);
    testFollowHostOff();
    testRootPick(SIDE_LEFT);
    testRootPick(SIDE_RIGHT);
    testBluetoothAndProfileButtons();
    testPortsDoNotMix();
    testScalePick();
    testThru();
    testDinOut();
    testExclusiveMidiOut();
    if (argc > 1) writeVectors(argv[1]);
    std::printf(failures ? "%d FAILED\n" : "all tests passed\n", failures);
    return failures ? 1 : 0;
}
