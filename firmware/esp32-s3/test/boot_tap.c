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
#define station_adapter_cycle(...) ((void)ca, (void)&buffer, abort(), (CycleResult){0})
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
static int64_t esp_timer_get_time(void) { return tick * 10000; }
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

int main(void) {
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
