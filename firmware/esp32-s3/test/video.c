#include <assert.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

enum { GPIO_NUM_38 = 38, RMT_CLK_SRC_DEFAULT = 1, ESP_OK = 0 };
typedef int esp_err_t;
typedef void *rmt_channel_handle_t, *rmt_encoder_handle_t;
typedef struct { int gpio_num, clk_src, resolution_hz, mem_block_symbols, trans_queue_depth; } rmt_tx_channel_config_t;
typedef struct { int unused; } rmt_copy_encoder_config_t;
typedef struct { int loop_count; struct { int eot_level, queue_nonblocking; } flags; } rmt_transmit_config_t;
typedef struct { int level0, duration0, level1, duration1; } rmt_symbol_word_t;

static int sent, logged, waits, fail_at, error;
static int64_t now = 5000000000, before;
static bool lit, enabled, pending;
static char result[160];
static int disables, fail_disable, releases;
#ifdef JOB_RESPONSE
static int64_t end_start;
#endif

#define pdMS_TO_TICKS(ms) ((ms) / 10)
void vTaskDelay(int ticks) { now += ticks * 10000; }
int64_t esp_timer_get_time(void) { return now; }
int rmt_new_tx_channel(const rmt_tx_channel_config_t *c, void **tx) {
    assert(c->gpio_num == 38 && c->resolution_hz == 20000000 && c->clk_src == RMT_CLK_SRC_DEFAULT);
    assert(c->mem_block_symbols >= 48 && c->trans_queue_depth == 1);
    if (error == -3) return error;
    *tx = &enabled;
    return 0;
}
int rmt_new_copy_encoder(const rmt_copy_encoder_config_t *c, void **enc) {
    assert(c);
    if (error == -4) return error;
    *enc = &sent;
    return 0;
}
int rmt_enable(void *tx) { assert(tx == &enabled); enabled = error != -5; return enabled ? 0 : -5; }
int rmt_disable(void *tx) {
    assert(tx == &enabled && enabled);
    if (++disables == fail_disable) return -1;
    pending = enabled = false;
    return 0;
}
int rmt_del_channel(void *tx) { assert(tx && !enabled); ++releases; return error == -6; }
int rmt_del_encoder(void *enc) { assert(enc && !enabled && !pending); ++releases; return error == -7; }

int rmt_transmit(void *tx, void *enc, const rmt_symbol_word_t *wave, size_t n, const rmt_transmit_config_t *c) {
    assert(error > -3 || error <= -6);
    assert(enabled && !pending && tx == &enabled && enc == &sent);
    assert(c->flags.queue_nonblocking && !c->flags.eot_level && !c->loop_count);
    assert(n == 26 * sizeof *wave && sent == logged);
    for (int i = 0; i <= 25; i += 25)
        assert(!wave[i].level0 && !wave[i].level1 && wave[i].duration0 + wave[i].duration1 == 2000);
    bool aborting = fail_at && sent >= fail_at;
    lit = !aborting && sent % 2;
    for (int i = 1; i <= 24; ++i) {
        int high = lit && i == 3 ? 14 : 6; // GRB 0x200000 or black
        assert(wave[i].level0 && !wave[i].level1 && wave[i].duration0 == high && wave[i].duration1 == 25-high);
    }
#ifdef JOB_RESPONSE
    if (sent == 5 && !aborting) end_start = now;
    else
#endif
    if (!aborting) assert(now == (sent ? before + 230 + (sent == 5 ? 1000000 : 200000) : 5000000000));
    before = now;
    now += 30;
    sent++;
    if (sent == fail_at && error == -1) return error;
    pending = true;
    return 0;
}
int rmt_tx_wait_all_done(void *tx, int timeout) {
    assert(tx && pending && timeout > 0 && timeout <= 100);
    waits++;
    now += 200;
    if (sent == fail_at && error == -2) return error;
    pending = false;
    return 0;
}

int record(const char *format, ...) {
    char actual[160], expected[160];
    va_list args;
    va_start(args, format);
    vsnprintf(actual, sizeof actual, format, args);
    va_end(args);
    const char *name = !logged ? "init" : logged <= 4 ? "start" : "end";
    int err = sent == fail_at ? error : 0;
    bool aborting = fail_at && sent > fail_at;
    snprintf(expected, sizeof expected, "E2L %s step=%d on=%d pre_us=%" PRId64 " post_us=%" PRId64 " err=%d\n",
             aborting ? "abort" : name, aborting ? 0 : logged <= 4 ? logged : logged - 4,
             lit, before, before + (err == -1 ? 30 : 230), err);
    assert(pending == (err == -2) && !strcmp(actual, expected));
    return ++logged;
}
#define printf record
#define puts(s) snprintf(result, sizeof result, "%s", (s))
#include "../main/video.c"
#undef printf
#undef puts

#ifndef JOB_RESPONSE

static void markers(void) {
    app_main();
    assert(sent == 11 && waits == 11 && logged == 11);
    assert(!lit && !enabled && !strcmp(result, "E2L done"));
}

static void failures(void) {
    int cases = error <= -3 ? 1 : 11;
    for (fail_at = 1; fail_at <= cases; ++fail_at) {
        sent = logged = waits = 0;
        now = 5000000000;
        app_main();
        int expected = error <= -3 ? 0 : fail_at + 1;
        assert(sent == expected && logged == sent && !pending && !enabled && !lit);
        assert(!strcmp(result, "E2L failed"));
    }
}

static void disable_failures(void) {
    for (fail_disable = 1; fail_disable <= 2; ++fail_disable) {
        enabled = pending = false;
        sent = logged = waits = disables = releases = 0;
        now = 5000000000;
        error = -2;
        fail_at = 2;
        app_main();
        assert(disables == fail_disable && sent == fail_disable + 1 && !releases);
        assert(enabled && !strcmp(result, "E2L failed"));
    }
}

int main(void) {
    markers();
    for (error = -1; error >= -5; --error) failures();
    disable_failures();
    return 0;
}
#endif
