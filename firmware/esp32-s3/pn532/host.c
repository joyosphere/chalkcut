#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static int failures, checks;
#define CHECK(name, test) do { ++checks; if (!(test)) { ++failures; \
    printf("%s:%d %s: %s\n", __FILE__, __LINE__, #name, #test); } } while (0)
static const uint8_t aid[] = {0,0xa4,4,0,7,0xd2,0x76,0,0,0x85,1,1,0};
static const uint8_t cc[] = {0,0xa4,0,12,2,0xe1,3}, ndef[] = {0,0xa4,0,12,2,0xe1,4};
static const uint8_t read_len[] = {0,0xb0,0,0,2}, read_body[] = {0,0xb0,0,2,16};
static const uint8_t body[] = "\xd1\x01\x0cU\x04" "example.org";
static int wakes, probes, bad, silent, taps, step, replies, waited;
static uint8_t rx[80], sent[15][32];
static int left, pos, fault, last_wakes, cancelled;
static void pause_ms(int ms) { waited = ms; left = 0; }
static int receive(uint8_t *p, int n, int ms) {
    assert(ms > 0 && ms <= 60000);
    if (left < n) return 0;
    memcpy(p, rx + pos, n);
    pos += n;
    left -= n;
    return 1;
}
static int transmit(const uint8_t *p, int n) {
    if (n == 2 && p[0] == 85 && p[1] == 85) { ++wakes; waited = 0; return 1; }
    if (n == 6 && !memcmp(p, "\0\0\xff\0\xff\0", 6)) {
        assert(taps == 3 && fault == 5 && !left && waited >= 10 && wakes > last_wakes);
        ++cancelled;
        return 1;
    }
    assert(n >= 9 && p[3] == n-7 && !memcmp(p, "\0\0\xff", 3) && p[5] == 0xd4 && !p[n-1]);
    uint8_t sum = 0, cmd = p[6], data[32] = {0};
    for (int i = 3; i < n; ++i) sum += p[i];
    assert(!sum);
    int len = 1;
    if (cmd == 2) {
        ++probes; assert(waited >= 10 && probes <= 8);
        if (silent-- > 0) return 1;
        memcpy(data, "\x32\x01\x06\x07", len = 4);
    } else if (cmd == 0x14) { assert(p[7] == 1); len = 0; }
    else if (cmd == 0x8c) {
        assert(n == 46 && !memcmp(p+7, "\5\4\0", 3) && p[13] == 0x20 && !p[42] && !p[43]);
        ++taps;
        last_wakes = wakes;
        step = 0;
        memcpy(data, "\x08\xe0\x80", len = 3);
    } else if (cmd == 0x86) {
        const uint8_t *seq[] = {read_len, aid, ndef, read_len, read_body};
        if (step == 5) data[0] = 0x29;
        else {
            const int sizes[] = {5,13,7,5,5};
            memcpy(data+1, seq[step], sizes[step]);
            len += sizes[step++];
        }
    } else {
        assert(cmd == 0x8e && replies < 15 && n <= 41);
        memcpy(sent[replies++], p+7, n-9);
    }
    memcpy(rx, "\0\0\xff\0\xff\0\0\0\xff", 9);
    rx[9] = len+2;
    rx[10] = -rx[9];
    rx[11] = 0xd5;
    rx[12] = cmd+1 + (fault == 1);
    if (fault == 2) rx[4] ^= 1;
    if (fault == 3) rx[10] ^= 1;
    if (fault == 4) rx[9] = 250, rx[10] = 6;
    memcpy(rx+13, data, len);
    for (int i = 11; i < 13+len; ++i) sum += rx[i];
    rx[13+len] = -sum + (bad-- > 0);
    rx[14+len] = pos = 0;
    left = (fault == 5 && cmd == 0x8c) ? 6 : 15+len;
    return 1;
}
#include "main/trial.c"

int main(void) {
    silent = 5;
    CHECK(absent, !start() && probes == 3 && wakes == 3);
    silent = probes = wakes = 0;
    bad = 3;
    CHECK(corrupt, !start() && probes == 3);
    for (fault = 1; fault <= 4; ++fault) {
        probes = 0;
        CHECK(invalid_frame, !start() && probes == 3);
    }
    fault = 0;
    silent = bad = 1;
    probes = wakes = 0;
    CHECK(wake, start() && probes == 3 && wakes == 3);
    int file = 0;
    uint8_t out[64] = {0};
#define APDU(...) respond(&file, (uint8_t[]){__VA_ARGS__}, sizeof((uint8_t[]){__VA_ARGS__}), out)
    CHECK(no_app, respond(&file, cc, sizeof cc, out) == 2 && out[0] != 0x90 && out[0]);
    CHECK(select, respond(&file, aid, 12, out) == 2 && out[0] == 0x90 && !out[1]);
    CHECK(select_cc, respond(&file, cc, sizeof cc, out) == 2 && out[0] == 0x90);
    const uint8_t caps[] = {0,15,0x20,0,32,0,32,4,6,0xe1,4,0,18,0,255,0x90,0};
    CHECK(cc_read, APDU(0,0xb0,0,0,15) == 17 && !memcmp(out, caps, 17));
    CHECK(cc_offset, APDU(0,0xb0,0,7,8) == 10 && !memcmp(out, caps+7, 10));
    CHECK(cc_bound, APDU(0,0xb0,0,14,2) == 2 && out[0] == 0x6b);
    CHECK(select_ndef, respond(&file, ndef, sizeof ndef, out) == 2 && out[0] == 0x90);
    CHECK(nlen, APDU(0,0xb0,0,0,2) == 4 && !memcmp(out, "\0\x10\x90\0", 4));
    CHECK(uri, APDU(0,0xb0,0,2,16) == 18 && !memcmp(out, body, 16) && out[16] == 0x90 && !out[17]);
    CHECK(overflow, APDU(0,0xb0,255,255,2) == 2 && out[0] == 0x6b);
    CHECK(end, APDU(0,0xb0,0,18,1) == 2 && out[0] == 0x6b);
    CHECK(zero, APDU(0,0xb0,0,0,0) == 2 && out[0] != 0x90);
    CHECK(truncated, APDU(0,0xb0,0,0) == 2 && out[0] != 0x90);
    CHECK(read_only, APDU(0,0xd6,0,0,1,1) == 2 && out[0] != 0x90);
    CHECK(bad_aid, APDU(0,0xa4,4,0,1,1) == 2 && out[0] != 0x90);
    CHECK(field_loss, tap() && replies == 5 && sent[0][0] == 0x69 && !memcmp(sent[4], body, 16));
    CHECK(second_tap, tap() && taps == 2 && replies == 10 && sent[5][0] == 0x69 && !memcmp(sent[9], body, 16));
    bad = 1;
    CHECK(bad_activation, !tap() && taps == 3 && replies == 10);
    taps = probes = wakes = 0;
    fault = 5; // ACK, then no external RF field.
    app_main();
    CHECK(idle_retry, taps == 3 && probes == 1 && last_wakes == 3);
    CHECK(cancel_wait, cancelled == 1 && wakes == 4);
    printf("%d checks, %d failures\n", checks, failures);
    return failures != 0;
}
