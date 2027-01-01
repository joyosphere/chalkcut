#include <string.h>
#include "esp_system.h"
#include "driver/uart.h"
#ifdef STATION_BOOT_TAP
#include "driver/gpio.h"
#endif
#include "esp_timer.h"
#include "nvs_flash.h"
#include "station_markers.h"
#include "station_net.h"
#include "station_usb.h"
#include "trial.h"

static QueueHandle_t events;
static bool connected(void) { return station_port.in && station_port.out && !station_port.gone; }
static bool read_byte(uint8_t *b) { return uart_read_bytes(UART_NUM_0, b, 1, 0) == 1; }
static void open_host(void);
#include "station_trial.h"
#include "station_light.h"
#ifdef ESP_PLATFORM
#include "driver/rmt_tx.h"
#endif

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

enum { EVENT_COUNT = 64 };
static void producer(void *arg) {
    while (!lost) {
        uart_event_t e;
        bool got = xQueueReceive(events, &e, waiting ? 1 : portMAX_DELAY);
        // A saturated queue could have dropped an error event.
        input(got ? e.size : 0, got && (e.type != UART_DATA || uxQueueMessagesWaiting(events) >= EVENT_COUNT - 1));
    }
    vTaskDelete(NULL);
}

static void log_line(const char *line) {
    // The UART driver serializes writes. Keep the LF with its line across tasks.
    char message[128];
    size_t n = strlen(line);
    if (n >= sizeof message) return;
    memcpy(message, line, n);
    message[n] = '\n';
    uart_write_bytes(UART_NUM_0, message, n + 1);
}

#ifdef STATION_BOOT_TAP
static void boot_tap(void *arg) {
    enum { WAIT_RELEASE, ARMED, PRESSED } state = WAIT_RELEASE;
    // Six equal samples at 10 ms intervals span about 50 ms.
    enum { STABLE = 6 };
    unsigned samples = 0;
    bool previous = false;
    while (!lost) {
        bool down = gpio_get_level(GPIO_NUM_0) == 0;
        if (down != previous) samples = 0;
        previous = down;
        if (samples < STABLE && ++samples == STABLE) {
            if (!down) {
                if (state == PRESSED) {
                    light_pulse(&light.tap);
                    log_line("CHALKCUT_TAP");
                }
                state = ARMED;
            } else if (state == ARMED) state = PRESSED;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    vTaskDelete(NULL);
}
#endif

static void daemon_task(void *arg) {
    uint32_t flags;
    for (;;) ESP_ERROR_CHECK(usb_host_lib_handle_events(portMAX_DELAY, &flags));
}

static void open_host(void) {
    usb_host_client_config_t config = {.max_num_event_msg = 5, .async.client_event_callback = event};
    if (usb_host_install(&(usb_host_config_t){.intr_flags = ESP_INTR_FLAG_LEVEL1}) != ESP_OK ||
        usb_host_client_register(&config, &station_port.client) != ESP_OK ||
        xTaskCreate(daemon_task, "host", 4096, NULL, 5, NULL) != pdPASS) loop.stopped = true;
}

static void restart(void) {
    uart_wait_tx_done(UART_NUM_0, pdMS_TO_TICKS(1000));
    esp_restart();
}

static bool token(void) {
    char scratch[STATION_TOKEN_LENGTH + 1];
    return station_adapter_token(scratch);
}

static bool start(const char *ssid, const char *password) {
    return station_net_start((StationNetConfig){ssid, password, STATION_SNTP}) == ESP_OK;
}

static CycleResult cycle(const char *host, unsigned short port, bool *entered) {
    extern const char ca[] asm("_binary_station_ca_pem_start");
    static CycleBuffer buffer;
    unsigned ip = station_net_ip();
    CycleResult result = station_adapter_cycle(&station_usb, (StationServer){host, ca, port},
                                               station_markers, station_marker_count, &buffer, entered);
    light_result(ip, result);
    return result;
}

void app_main(void) {
    static const StationLoopIO io = {restart, station_provision, settings, token, start, station_net_ready,
                                     esp_timer_get_time, cycle, log_line};
    uart_config_t uart = {.baud_rate=9600, .data_bits=UART_DATA_8_BITS, .stop_bits=UART_STOP_BITS_1,
                          .parity=UART_PARITY_DISABLE, .source_clk=UART_SCLK_DEFAULT};
    if (nvs_flash_init() != ESP_OK ||
        uart_param_config(UART_NUM_0, &uart) != ESP_OK ||
        uart_driver_install(UART_NUM_0, 4096, 1024, EVENT_COUNT, &events, 0) != ESP_OK ||
        xTaskCreate(producer, "serial", 3072, NULL, 6, NULL) != pdPASS) return;

    light_start();
    station_usb.attempt = light_attempt;
    station_usb.failed = light_failed;
#ifdef STATION_BOOT_TAP
    gpio_config_t boot = {.pin_bit_mask = 1ULL << GPIO_NUM_0, .mode = GPIO_MODE_INPUT,
                          .pull_up_en = GPIO_PULLUP_ENABLE};
    // Optional input: setup failure must not stop provisioning or polling.
    if (gpio_config(&boot) == ESP_OK) xTaskCreate(boot_tap, "boot", 3072, NULL, 2, NULL);
#endif

    while (!lost) {
        step(&io);
        if (serial.read == serial.written) vTaskDelay(1);
    }
}
