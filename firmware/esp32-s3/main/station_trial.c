#include <string.h>
#include "driver/gpio.h"
#include "driver/uart.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "station_markers.h"
#include "station_net.h"
#include "station_usb.h"
#include "trial.h"

static QueueHandle_t events;
static usb_device_handle_t device;
static uint8_t address;
static bool connected(void) { return station_port.in && station_port.out && !station_port.gone; }
static bool read_byte(uint8_t *b) { return uart_read_bytes(UART_NUM_0, b, 1, 0) == 1; }
static void open_host(void);
#include "station_trial.h"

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
    uart_write_bytes(UART_NUM_0, line, strlen(line));
    uart_write_bytes(UART_NUM_0, "\n", 1);
}

static void daemon_task(void *arg) {
    uint32_t flags;
    for (;;) ESP_ERROR_CHECK(usb_host_lib_handle_events(portMAX_DELAY, &flags));
}

static void event(const usb_host_client_event_msg_t *msg, void *arg) {
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) address = msg->new_dev.address;
    else if (msg->dev_gone.dev_hdl == device) station_port.gone = true;
}

static void open_host(void) {
    usb_host_client_config_t config = {.max_num_event_msg = 5, .async.client_event_callback = event};
    if (usb_host_install(&(usb_host_config_t){.intr_flags = ESP_INTR_FLAG_LEVEL1}) != ESP_OK ||
        usb_host_client_register(&config, &station_port.client) != ESP_OK ||
        xTaskCreate(daemon_task, "host", 4096, NULL, 5, NULL) != pdPASS) station_port.gone = true;
}

static bool bind_printer(void) {
    Printer p = {0};
    usb_device_info_t info;
    const usb_config_desc_t *cfg;
    StationPort *port = &station_port;
    if (usb_host_device_open(port->client, address, &device) != ESP_OK ||
        usb_host_device_info(device, &info) != ESP_OK || !zd421((const uint8_t *)info.str_desc_product) ||
        usb_host_get_active_config_descriptor(device, &cfg) != ESP_OK ||
        !select_printer(&p, (const uint8_t *)cfg, cfg->wTotalLength) ||
        usb_host_interface_claim(port->client, device, p.interface, 0) != ESP_OK ||
        usb_host_transfer_alloc(256, 0, &port->out) != ESP_OK ||
        usb_host_transfer_alloc(p.in_mps, 0, &port->in) != ESP_OK) return false;
    port->in->device_handle = port->out->device_handle = device;
    port->in->bEndpointAddress = p.in;
    port->in->num_bytes = p.in_mps;
    port->out->bEndpointAddress = p.out;
    return true;
}

static bool held(void) {
    char id[37];
    return station_hold_check(&station_usb.hold, id);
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
    return station_adapter_cycle(&station_usb, (StationServer){host, ca, port},
                                 station_markers, station_marker_count, &buffer, entered);
}

void app_main(void) {
    static const StationLoopIO io = {held, station_provision, settings, token, start, station_net_ready,
                                     esp_timer_get_time, cycle, log_line};
    uart_config_t uart = {.baud_rate=9600, .data_bits=UART_DATA_8_BITS, .stop_bits=UART_STOP_BITS_1,
                          .parity=UART_PARITY_DISABLE, .source_clk=UART_SCLK_DEFAULT};
    if (nvs_flash_init() != ESP_OK ||
        gpio_config(&(gpio_config_t){.pin_bit_mask=1, .mode=GPIO_MODE_INPUT, .pull_up_en=GPIO_PULLUP_ENABLE}) != ESP_OK ||
        uart_param_config(UART_NUM_0, &uart) != ESP_OK ||
        uart_driver_install(UART_NUM_0, 4096, 1024, EVENT_COUNT, &events, 0) != ESP_OK ||
        xTaskCreate(producer, "serial", 3072, NULL, 6, NULL) != pdPASS) return;

    int64_t next = 0;
    while (!lost) {
        int64_t now = esp_timer_get_time();
        if (!station_boot_confirmed(&boot) && now >= next) {
            sample(!gpio_get_level(GPIO_NUM_0), now);
            next = now + 15000;
        }
        if (station_port.client && !station_port.gone) {
            esp_err_t err = usb_host_client_handle_events(station_port.client, 0);
            if ((err != ESP_OK && err != ESP_ERR_TIMEOUT) || (address && !device && !bind_printer()))
                station_port.gone = true;
        }
        step(&io);
        if (serial.read == serial.written) vTaskDelay(1);
    }
}
