#pragma once
#ifdef ESP_PLATFORM
#include "driver/rmt_tx.h"
#endif

// Only the timer task touches RMT. Publish deadlines without waiting for a frame.
static portMUX_TYPE light_lock = portMUX_INITIALIZER_UNLOCKED;
static struct Light {
    int64_t boot, tap, attempt, candidate, error, fresh;
    unsigned ip;
} light;

static void light_pulse(int64_t *until) {
    portENTER_CRITICAL(&light_lock);
    *until = esp_timer_get_time() + 350000;
    portEXIT_CRITICAL(&light_lock);
}

static void light_attempt(void) { light_pulse(&light.attempt); }

static void light_result(unsigned ip, CycleResult result) {
    int64_t now = esp_timer_get_time();
    bool candidate = result.outcome == CYCLE_CANDIDATE && result.recorded;
    portENTER_CRITICAL(&light_lock);
    light.ip = 0;
    if (candidate || result.outcome == CYCLE_NO_JOB) {
        light.ip = ip;
        light.fresh = now + 10000000;
        if (candidate) light.candidate = now + 800000;
    } else light.error = now + 800000;
    portEXIT_CRITICAL(&light_lock);
}

enum Color { DARK, WHITE, AMBER, BLUE, PURPLE, GREEN, CYAN, YELLOW, PINK, RED };
static enum Color light_color(int64_t now) {
    bool printer = printer_ready;
    unsigned ip = station_net_ip();
    portENTER_CRITICAL(&light_lock);
    if (!printer || !ip || lost) light.ip = 0;
    struct Light s = light;
    portEXIT_CRITICAL(&light_lock);
    if (now < s.error) return RED;
    if (now < s.tap) return CYAN;
    if (now < s.attempt) return YELLOW;
    if (now < s.candidate) return PINK;
    int64_t age = now - s.boot;
    if (age < 400000) return age < 300000 ? WHITE : DARK;
    int phase = (age - 400000) % 3000000;
    if (ip && ip == s.ip && now < s.fresh)
        return phase < 300000 && phase % 200000 < 100000 ? GREEN : DARK;
    if (phase % 400000 >= 200000) return DARK;
    if (!printer) return phase < 200000 ? AMBER : DARK;
    if (!ip) return phase < 600000 ? BLUE : DARK;
    return phase < 1000000 ? PURPLE : DARK;
}

static rmt_channel_handle_t led;
static rmt_encoder_handle_t encoder;
static void light_tick(void *arg) {
    // Asynchronous RMT borrows the GRB bytes until the transaction is done.
    static const uint8_t grb[][3] = {
        [DARK]={0}, [WHITE]={16,16,16}, [AMBER]={5,16,0}, [BLUE]={0,0,16},
        [PURPLE]={0,16,16}, [GREEN]={16,0,0}, [CYAN]={16,0,16},
        [YELLOW]={16,16,0}, [PINK]={0,16,8}, [RED]={0,16,0}
    };
    static int shown = -1;
    int color = light_color(esp_timer_get_time());
    rmt_transmit_config_t tx = {.flags.queue_nonblocking = 1};
    if (shown != color && rmt_transmit(led, encoder, grb[color], 3, &tx) == ESP_OK) shown = color;
}

static void light_start(void) {
    rmt_tx_channel_config_t channel = {.gpio_num = GPIO_NUM_38, .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 20000000, .mem_block_symbols = 48, .trans_queue_depth = 1};
    rmt_bytes_encoder_config_t bits = {
        .bit0 = {.level0=1, .duration0=6, .duration1=19},
        .bit1 = {.level0=1, .duration0=14, .duration1=11}, .flags.msb_first=1};
    esp_timer_create_args_t options = {.callback=light_tick, .name="status", .skip_unhandled_events=true};
    esp_timer_handle_t timer;
    if (rmt_new_tx_channel(&channel, &led) || rmt_new_bytes_encoder(&bits, &encoder) ||
        rmt_enable(led) || esp_timer_create(&options, &timer)) return;
    light = (struct Light){.boot = esp_timer_get_time()};
    esp_timer_start_periodic(timer, 20000);
}
