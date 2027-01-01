#pragma once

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

static void light_failed(void) { light_result(0, (CycleResult){.outcome=CYCLE_UNKNOWN}); }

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
