#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "trial.h"

static void selection(void) {
    uint8_t cfg[] = {
        9,2,41,0,2,1,0,128,50, 9,4,0,0,0,3,1,2,0,
        9,4,3,0,2,7,1,2,0, 7,5,0x84,2,64,0,0, 7,5,2,2,64,0,0
    };
    uint8_t name[] = {14,3,' ',0,'Z',0,'D',0,'4',0,'2',0,'1',0};
    assert(zd421(name) && !zd421(NULL));
    name[12] = '0';
    assert(!zd421(name));
    Printer p = {.armed = true};
    assert(select_printer(&p, cfg, sizeof cfg));
    assert(!p.armed && p.interface == 3 && p.in == 0x84 && p.out == 2);
    assert(!select_printer(&p, cfg, sizeof cfg - 1));
    // Alternate setting, endpoint count, class tuple, addresses and transfer types.
    const uint8_t bad[][2] = {{21,1},{22,1},{23,3},{24,2},{25,1},{29,128},{30,3},{36,16},{37,1}};
    for (size_t i = 0; i < sizeof bad / sizeof *bad; ++i) {
        int offset = bad[i][0];
        uint8_t old = cfg[offset];
        cfg[offset] = bad[i][1];
        assert(!select_printer(&p, cfg, sizeof cfg));
        cfg[offset] = old;
    }
}

enum { BYTES = sizeof LABEL - 1, CHUNKS = (BYTES + 255) / 256, OUTS = CHUNKS + 1 };
static int writes, reads, fail_at;
static enum { OK, READ_FAIL, WRITE_FAIL, COMMIT_FAIL, SHORT, UNPLUG, REJECT } failure;
static bool pending, committed;
int nvs_get_str(nvs_handle_t h, const char *key, char *value, size_t *length) {
    assert(h == 1 && !strcmp(key, ATTEMPT) && !value && length);
    return failure == READ_FAIL ? -1 : committed ? 0 : ESP_ERR_NVS_NOT_FOUND;
}
int nvs_set_str(nvs_handle_t h, const char *key, const char *value) {
    assert(h == 1 && !strcmp(key, ATTEMPT) && !strcmp(value, JOB));
    assert(!committed);
    pending = true;
    return failure == WRITE_FAIL ? -1 : 0;
}
int nvs_commit(nvs_handle_t h) {
    assert(h == 1 && pending);
    committed = true;
    return failure == COMMIT_FAIL ? -1 : 0;
}
int bulk(uint8_t ep, const char *data, int length) {
    if (!data) {
        assert(ep == 0x84 && length == 256 && writes == OUTS);
        ++reads;
        return 12;
    }
    assert(committed && (!failure || failure >= SHORT));
    assert(ep == 2 && length > 0 && length <= 256 && writes < OUTS);
    if (writes == CHUNKS) {
        assert(length == 3 && !memcmp(data, "~HS", 3));
    } else {
        int offset = writes * 256;
        assert(length == (writes == CHUNKS - 1 ? BYTES - offset : 256));
        assert(!memcmp(data, &LABEL[offset], length));
    }
#ifdef JOB_RESPONSE
    completed_us = writes + 2;
#endif
    if (++writes != fail_at) return length;
    if (failure == REJECT) return REJECTED;
    return failure == SHORT ? length - 1 : failure == UNPLUG ? -1 : length;
}

static Result press(const char *id) {
    Printer p = {.in = 0x84, .in_mps = 64, .out = 2};
    int before = writes;
    assert(button(&p, true, 1, id) == IDLE);
    assert(button(&p, false, 1, id) == IDLE && writes == before);
    Result result = button(&p, true, 1, id);
    assert(button(&p, true, 1, id) == IDLE);
    return result;
}

static void status_response(void) {
    const uint8_t response[] = "\0020,0\003\r\n\0021,2\003\r\n\0020,1\003\r\n";
    size_t n = sizeof response - 1;
    assert(hs_framed(response, n));
    assert(!hs_framed(response, n - 1) && !hs_framed(response, n + 1));
    assert(!hs_framed(response + 1, n - 1) && !hs_framed(response, 7));
}

static void explicit_send(void) {
    assert(CHUNKS > 1 && BYTES % 256);
    assert(press(JOB) == UNKNOWN && writes == OUTS && reads == 1);
    assert(press(JOB) == UNKNOWN && writes == OUTS && reads == 1);
    failure = READ_FAIL;
    assert(press(JOB) == UNKNOWN && writes == OUTS);
}

static void disconnect_reconnect(void) {
    for (failure = SHORT; failure <= REJECT; ++failure) {
        for (fail_at = 1; fail_at <= OUTS; ++fail_at) {
            pending = committed = false;
            reads = writes = 0;
            Result expected = failure == REJECT && fail_at == 1 ? NOT_SENT : UNKNOWN;
            assert(press(JOB) == expected && writes == fail_at && !reads);
            assert(press(JOB) == UNKNOWN && writes == fail_at && !reads);
        }
    }
}

#ifdef JOB_RESPONSE
#define HV "JOB[" JOB "]\r\n"
#define ROW "\002x\003\r\n"
#define HS ROW ROW ROW
static const char *stream;
static int step, tick, errors;
static Observation seen;
static const char *reason;
int64_t completed_us;
int64_t now_us(void) { return 1; }
bool video_begin(void) { return true; }
bool video_end(void) { return true; }
void report_marker(int64_t request, bool ok) { assert(request == 1 && ok); }
void report(Observation o, const char *stop) { seen = o; reason = stop; }
int receive(const Printer *p, int64_t until, const uint8_t **data) {
    assert(p->in == 0x84 && p->in_mps == 64 && writes == OUTS && until == OUTS + 3000001);
    ++reads;
    if (!stream || !*stream) return tick ? 0 : -1;
    *data = (const uint8_t *)stream;
    int n = strlen(stream) < (size_t)step ? (int)strlen(stream) : step;
    stream += n;
    completed_us += tick;
    return n;
}

static void sample(const char *input, int chunk, int delay) {
    stream = input;
    step = chunk;
    tick = delay;
    reason = "";
    seen = (Observation){0};
    pending = committed = false;
    failure = OK;
    writes = reads = 0;
    assert(press(JOB) == UNKNOWN && writes == OUTS && committed);
    int count = reads;
    assert(press(JOB) == UNKNOWN && writes == OUTS && reads == count);
}

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "%d: %s\n", __LINE__, #x); ++errors; } } while (0)
static void responses(void) {
    int t = OUTS + 1, n = sizeof HV - 1;
    sample(HV HS, 1, 1);
    CHECK(seen.request == 1 && seen.out == OUTS && seen.status_out == t);
    CHECK(seen.match && seen.hv_first == t+1 && seen.hv_end == t+n);
    CHECK(seen.frames == 3 && seen.hs_first == t+n+1 && seen.hs_end == t+n+15);
    sample(HS HV, 256, 1);
    CHECK(seen.match && seen.frames == 3 && seen.hs_end == seen.hv_first && seen.hv_end == t+1);
    sample("JOB[01a2a750-7b88-4483-8d57-ace17abaea4a]\r\n" HS, 256, 1);
    CHECK(!seen.match && seen.hv_end == t+1 && !seen.frames && !strcmp(reason, "mismatch"));
    sample("JOB[01a2a750-7b88-7483-8d57-ace17abaea4a]\r\n", 1, 1);
    CHECK(!seen.match && !strcmp(reason, "mismatch"));
    sample("JUNK\n", 1, 1);
    CHECK(!seen.match && !seen.hv_end && !strcmp(reason, "malformed"));
    sample(HV HS HV, n+15, 1);
    CHECK(reads == 2 && !strcmp(reason, "duplicate"));
    sample(HS ROW, 256, 1);
    CHECK(seen.frames == 3 && !strcmp(reason, "duplicate"));
    sample("\002\003\r\n", 2, 1);
    CHECK(!seen.frames && !strcmp(reason, "malformed"));
    sample("JOB[abc", 2, 1);
    CHECK(!seen.hv_end && !strcmp(reason, "partial"));
    sample("", 1, 1);
    CHECK(reads == 1 && !strcmp(reason, "window"));
    sample(ROW, 1, 0);
    CHECK(seen.frames == 1 && !strcmp(reason, "usb"));
    sample(HS HV, 15, 1500000);
    CHECK(reads == 2 && seen.frames == 3 && !seen.hv_first && !strcmp(reason, "window"));
    char large[258];
    memset(large, 'x', 257);
    large[0] = 2;
    large[257] = 0;
    sample(large, 128, 1);
    CHECK(reads == 2 && !strcmp(reason, "limit"));
    sample(large, 200, 1);
    CHECK(reads == 2 && !strcmp(reason, "limit"));
    failure = UNPLUG;
    fail_at = OUTS;
    pending = committed = false;
    writes = reads = 0;
    assert(press(JOB) == UNKNOWN && !reads && writes == OUTS);
    CHECK(seen.out == OUTS && !seen.status_out && !strcmp(reason, "usb"));
    sample("\002xy\r\n", 1, 1); // Long enough, but missing ETX.
    CHECK(!seen.frames && !strcmp(reason, "malformed"));
    sample("\002x\001\003\r\n", 1, 1); // Control byte before a valid trailer.
    CHECK(!seen.frames && !strcmp(reason, "malformed"));
    assert(!errors);
}
#endif

int main(void) {
    selection();
    status_response();
    assert(sizeof JOB == 37 && JOB[14] == '7' && strchr("89ab", JOB[19]));
    assert(press("01a2a750-7b88-4483-8d57-ace17abaea4a") == NOT_SENT && !pending);
    assert(press("01a2a750-7b88-7483-8d57-ace17abaea4a") == NOT_SENT && !pending);
    failure = READ_FAIL;
    assert(press(JOB) == UNKNOWN && !pending && !writes);
    for (failure = WRITE_FAIL; failure <= COMMIT_FAIL; ++failure) {
        assert(press(JOB) == NOT_SENT && !writes);
        pending = committed = false;
    }
    failure = OK;
    explicit_send();
    disconnect_reconnect();
#ifdef JOB_RESPONSE
    responses();
#endif
    puts("selection, status_response, identity, storage_errors, explicit_send, restart, disconnect_reconnect passed");
}
