#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#ifdef ESP_PLATFORM
#include "driver/rmt_tx.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#endif

static rmt_channel_handle_t tx;
static rmt_encoder_handle_t encoder;

static bool emit(const char *name, int step, bool on) {
    // SK68XXMINI-HS: 100 us low on both sides, GRB most significant bit first.
    static rmt_symbol_word_t wave[26];
    wave[0] = wave[25] = (rmt_symbol_word_t){.duration0 = 1000, .duration1 = 1000};
    unsigned grb = on ? 0x200000 : 0;
    for (int i = 0; i < 24; ++i) {
        int high = grb & (1u << (23 - i)) ? 14 : 6;
        wave[i+1] = (rmt_symbol_word_t){.level0 = 1, .duration0 = high, .duration1 = 25 - high};
    }
    rmt_transmit_config_t config = {.flags.queue_nonblocking = 1};
    int64_t before = esp_timer_get_time();
    esp_err_t err = rmt_transmit(tx, encoder, wave, sizeof wave, &config);
    if (!err) err = rmt_tx_wait_all_done(tx, 100);
    int64_t after = esp_timer_get_time();
    printf("E2L %s step=%d on=%d pre_us=%" PRId64 " post_us=%" PRId64 " err=%d\n",
           name, step, on, before, after, err);
    return !err;
}

static bool marker(const char *name, int pulses) {
    for (int i = 1; i <= 2 * pulses; ++i) {
        if (i > 1) vTaskDelay(pdMS_TO_TICKS(200));
        if (!emit(name, i, i % 2)) return false;
    }
    return true;
}

static bool start(void) {
    if (!emit("init", 0, false)) return false;
    vTaskDelay(pdMS_TO_TICKS(200));
    return marker("start", 2);
}

static bool finish(bool ok) {
    // Stop a timed-out transaction before touching its static waveform again.
    if (rmt_disable(tx)) return false;
    if (!ok && !rmt_enable(tx)) {
        emit("abort", 0, false);
        if (rmt_disable(tx)) return false;
    }
    if (rmt_del_encoder(encoder)) ok = false;
    if (rmt_del_channel(tx)) ok = false;
    return ok;
}

bool video_begin(void) {
    rmt_tx_channel_config_t config = {.gpio_num = GPIO_NUM_38, .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 20000000, .mem_block_symbols = 48, .trans_queue_depth = 1};
    if (rmt_new_tx_channel(&config, &tx)) return false;
    if (rmt_new_copy_encoder(&(rmt_copy_encoder_config_t){}, &encoder)) {
        rmt_del_channel(tx);
        return false;
    }
    if (rmt_enable(tx)) {
        rmt_del_encoder(encoder);
        rmt_del_channel(tx);
        return false;
    }
    if (!start()) return finish(false);
#ifdef JOB_RESPONSE
    vTaskDelay(pdMS_TO_TICKS(200));
#endif
    return true;
}

bool video_end(void) {
    return finish(marker("end", 3));
}

#ifndef JOB_RESPONSE
void app_main(void) {
    puts("E2L offline");
    bool ok = video_begin();
    if (ok) vTaskDelay(pdMS_TO_TICKS(1000));
    puts(ok && video_end() ? "E2L done" : "E2L failed");
}
#endif
