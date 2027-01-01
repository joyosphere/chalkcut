#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "station_loop.h"
typedef int usb_host_client_handle_t, usb_transfer_t, QueueHandle_t;
#include "station_usb.h"
#include "station_net.h"

StationPort station_port;
static StationLoop loop;
static bool lost;
static size_t waiting;
static struct { int read, written; } serial;
static void step(const StationLoopIO *);
static bool settings(StationSettings *s) { return false; }
const char *station_provision(char *s, size_t n) { return "ok"; }
bool station_net_ready(void) { return false; }
int station_net_start(StationNetConfig c) { abort(); }
bool station_adapter_token(char *s) { abort(); }
#define STATION_SNTP "time.test"
StationDevice station_usb;
static CycleResult reply;
static unsigned ip, calls;
static bool printer_ready;
unsigned station_net_ip(void) { return ip; }
#define station_adapter_cycle(...) ((void)ca, (void)&buffer, calls++, reply)
#define nvs_flash_init() ESP_OK
#define esp_restart() abort()
#define usb_host_lib_handle_events(t,f) ((void)(f), abort())
#define ESP_ERROR_CHECK(e) (e)
typedef struct { int max_num_event_msg; struct { int client_event_callback; } async; } usb_host_client_config_t;
#define event 0
#define usb_host_install(c) ESP_OK
#define usb_host_client_register(c,p) ((void)(c), ESP_OK)
typedef struct { int baud_rate, data_bits, stop_bits, parity, source_clk; } uart_config_t;
typedef struct { int type, size; } uart_event_t;
enum { UART_NUM_0, UART_DATA_8_BITS, UART_STOP_BITS_1, UART_PARITY_DISABLE, UART_SCLK_DEFAULT, UART_DATA };
#define uart_param_config(u,c) (assert((u)==0 && (c)->baud_rate==9600), ESP_OK)
#define uart_driver_install(u,r,t,n,q,f) ((void)(q), ESP_OK)
#define uart_read_bytes(...) 0
#define uart_wait_tx_done(...) ((void)0)
#define xQueueReceive(q,e,t) ((void)(t), *(e)=(uart_event_t){0}, false)
#define uxQueueMessagesWaiting(q) 0
#define input(n,f) ((void)(n), (void)(f))
#define vTaskDelete(t) ((void)0)
enum { pdPASS = 1, portMAX_DELAY = 1000, GPIO_NUM_0 = 0, GPIO_MODE_INPUT = 1, GPIO_PULLUP_ENABLE = 1 };
typedef struct { int pin_bit_mask, mode, pull_up_en; } gpio_config_t;
static void (*button)(void *);
static void producer(void *);
static bool configured, receiving, fail_gpio, fail_task;
static int xTaskCreate(void (*fn)(void *), const char *name, int stack, void *arg, int prio, void *handle) {
    if (fn == producer) receiving = true;
    else {
        assert(!button && prio < 6 && configured);
        if (fail_task) return 0;
        button = fn;
    }
    return pdPASS;
}
static int gpio_config(const gpio_config_t *c) {
    assert(c->pin_bit_mask == 1 && c->mode == GPIO_MODE_INPUT && c->pull_up_en == GPIO_PULLUP_ENABLE);
    configured = true;
    return fail_gpio ? -1 : ESP_OK;
}
static const char *levels;
static unsigned tick, writes, taps, at[8], steps, failures;
static int gpio_get_level(int pin) { assert(pin == 0); return levels[tick] == '1'; }
static int64_t base;
static int64_t esp_timer_get_time(void) { return base + tick * 10000; }
#define pdMS_TO_TICKS(n) (n)
static void vTaskDelay(int ms) {
    if (lost && ms == 1) return; // Main loop idle tick.
    assert(ms == 10 && tick < strlen(levels));
    if (!levels[++tick]) lost = true;
}
static bool provisioned;
static int uart_write_bytes(int port, const void *buf, size_t n) {
    assert(port == 0);
    writes++;
    if (n == 3 && !memcmp(buf, "ok\n", 3)) provisioned = true;
    if (n == 13 && !memcmp(buf, "CHALKCUT_TAP\n", 13)) {
        assert(taps < 8);
        at[taps++] = tick;
    }
    return n;
}
typedef int portMUX_TYPE, esp_timer_handle_t, rmt_channel_handle_t, rmt_encoder_handle_t;
enum { portMUX_INITIALIZER_UNLOCKED, GPIO_NUM_38 = 38, RMT_CLK_SRC_DEFAULT };
#define portENTER_CRITICAL(p) ((void)(p))
#define portEXIT_CRITICAL(p) ((void)(p))
typedef struct { void (*callback)(void *); const char *name; bool skip_unhandled_events; } esp_timer_create_args_t;
typedef struct { int gpio_num, clk_src, resolution_hz, mem_block_symbols, trans_queue_depth; } rmt_tx_channel_config_t;
typedef struct { struct { int duration0, level0, duration1, level1; } bit0, bit1; struct { int msb_first; } flags; } rmt_bytes_encoder_config_t;
typedef struct { struct { int queue_nonblocking; } flags; } rmt_transmit_config_t;
static void (*refresh)(void *);
static bool unavailable, busy;
static unsigned rgb, frames, setups;
static int rmt_new_tx_channel(const rmt_tx_channel_config_t *c, int *ch) {
    assert(c->gpio_num == 38 && c->resolution_hz == 20000000 && c->trans_queue_depth == 1);
    setups++;
    return unavailable ? -1 : ESP_OK;
}
#define rmt_new_bytes_encoder(c,e) (assert((c)->flags.msb_first && (c)->bit0.duration0 == 6 && (c)->bit1.duration0 == 14), ESP_OK)
#define rmt_enable(c) ESP_OK
#define esp_timer_create(c,t) (refresh = (c)->callback, ESP_OK)
#define esp_timer_start_periodic(t,n) ((void)(t), assert((n) == 20000), ESP_OK)
static int rmt_transmit(int ch, int encoder, const uint8_t *p, size_t n, const rmt_transmit_config_t *c) {
    assert(c->flags.queue_nonblocking && n == 3);
    frames++;
    if (busy) return -1;
    rgb = (p[1] << 16) | (p[0] << 8) | p[2];
    return ESP_OK;
}
#include <station_trial.c>

static void step(const StationLoopIO *io) {
    steps++;
    io->log(io->provision(NULL, 0));
    if (button) button(NULL); // Simulate a blocked station cycle while the sampler runs.
    lost = true;
}
#define CHECK(test) do { if (!(test)) { fprintf(stderr, "%s:%d: %s\n", name, __LINE__, #test); failures++; } } while (0)
static void run(const char *name, const char *trace, unsigned first, unsigned second) {
    levels = trace;
    tick = writes = taps = steps = 0;
    button = NULL;
    lost = configured = receiving = provisioned = false;
    app_main();
    CHECK(steps == 1 && receiving && provisioned && writes == taps + 1);
#ifdef STATION_BOOT_TAP
    CHECK(configured && !!button == !(fail_gpio || fail_task));
    CHECK(taps == !!first + !!second && (!first || at[0] == first) && (!second || at[1] == second));
#else
    CHECK(!configured && !button && !taps);
#endif
}

static unsigned at_ms(int ms) {
    base = ms * 1000;
    tick = 0;
    if (refresh) refresh(NULL);
    return rgb;
}
static void lights(void) {
    const char *name = "station lights";
    unavailable = true;
    run("LED unavailable", "111111000000111111", 17, 0);
    CHECK(setups == 1 && !refresh);
    unavailable = false;
    run("LED ready", "111111", 0, 0);
    lost = false;
    busy = true;
    CHECK(at_ms(60) == 0 && frames == 1);
    busy = false;
    CHECK(at_ms(80) == 0x101010 && at_ms(280) == 0x101010 && frames == 2);
    CHECK(at_ms(300) == 0 && at_ms(400) == 0x100500 && !at_ms(600) && !at_ms(800) && at_ms(3400) == 0x100500);
    printer_ready = true;
    CHECK(at_ms(3410) == 0x000010 && !at_ms(3600) && at_ms(3800) == 0x000010 && !at_ms(4200));
    ip = 1;
    CHECK(at_ms(6400) == 0x100010 && !at_ms(6600) && at_ms(6800) == 0x100010 &&
          !at_ms(7000) && at_ms(7200) == 0x100010 && !at_ms(7600));
    bool entered = false;
    at_ms(8450);
    cycle("", 0, &entered);
    CHECK(at_ms(9400) == 0x001000 && !at_ms(9500) && at_ms(9600) == 0x001000 && !at_ms(9700));
    CHECK(at_ms(18449) == 0x001000 && at_ms(18450) == 0x100010);
    cycle("", 0, &entered);
    CHECK(at_ms(18451) == 0x001000);
    ip = 0;
    CHECK(at_ms(18452) == 0x000010);
    ip = 2;
    CHECK(at_ms(18453) == 0x100010);
    cycle("", 0, &entered);
    CHECK(at_ms(18454) == 0x001000);
    ip = 3; // Lost and regained between ticks.
    CHECK(at_ms(18455) == 0x100010);
    if (station_usb.attempt) station_usb.attempt();
    CHECK(at_ms(18460) == 0x101000);
    reply = (CycleResult){.outcome=CYCLE_CANDIDATE, .recorded=true};
    cycle("", 0, &entered);
    CHECK(at_ms(18480) == 0x101000 && at_ms(18860) == 0x100008);
#ifdef STATION_BOOT_TAP
    levels = "111111000000111111";
    if (button) button(NULL);
    lost = false;
    CHECK(at_ms(19040) == 0x001010);
#endif
    reply.recorded = false;
    cycle("", 0, &entered);
    CHECK(at_ms(19060) == 0x100000 && at_ms(21400) == 0x100010);
    reply.outcome = CYCLE_CLAIM_UNKNOWN;
    cycle("", 0, &entered);
    CHECK(at_ms(21420) == 0x100000 && calls == 6);
    at_ms(24400);
    reply = (CycleResult){.outcome=CYCLE_CANDIDATE, .recorded=true};
    cycle("", 0, &entered);
    CHECK(at_ms(27400) == 0x001000);
    printer_ready = false;
    CHECK(at_ms(27401) == 0x100500);
    printer_ready = true;
    CHECK(at_ms(27402) == 0x100010);
    if (station_usb.failed) station_usb.failed();
    CHECK(at_ms(27403) == 0x100000);
    base = 0;
}
int main(void) {
    lights();
    run("one release", "111111000000111111", 17, 0);
    run("held at boot", "000000011111000000111111000000111111", 35, 0);
    run("long hold", "111111000000000000000111111111111", 26, 0);
    run("press bounce", "11111100000111111000000111111", 28, 0);
    run("release bounce", "11111100000011111000000111111", 28, 0);
    run("two presses", "111111000000111111000000111111", 17, 29);
    run("held past final sample", "111111000000111111000000000000", 17, 0);
    fail_gpio = true;
    run("GPIO failure", "111111000000111111", 0, 0);
    fail_gpio = false;
    fail_task = true;
    run("task failure", "111111000000111111", 0, 0);
    return failures != 0;
}
