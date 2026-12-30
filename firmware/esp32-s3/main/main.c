#include <string.h>
#ifdef ESP_PLATFORM
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "usb/usb_host.h"
#endif
#include "trial.h"

static usb_host_client_handle_t client;
static usb_device_handle_t device;
static usb_transfer_t *transfer;
static uint8_t address;
static bool gone, busy;

enum { WINDOW = -3 };
#ifdef JOB_RESPONSE
int64_t completed_us;
static int64_t deadline;
int64_t now_us(void) { return esp_timer_get_time(); }
static bool expired(void) { return deadline && now_us() >= deadline; }

int receive(const Printer *p, int64_t until, const uint8_t **data) {
    deadline = until;
    int n;
    // A full packet must complete even if no short packet follows.
    do n = bulk(p->in, NULL, p->in_mps); while (n == 0);  // Empty packets do not end the window.
    deadline = 0;
    if (n > 0) *data = transfer->data_buffer;
    return n == WINDOW ? 0 : n;
}

void report_marker(int64_t request, bool ok) {
    ESP_LOGI("E2M", JOB " request_us=%lld markers=%s", request, ok ? "complete" : "invalid");
}

void report(Observation o, const char *stop) {
    ESP_LOGI("E2V", JOB " request_us=%lld out_us=%lld status_out_us=%lld", o.request, o.out, o.status_out);
    ESP_LOGI("E2V", JOB " hv_first_us=%lld hv_end_us=%lld match=%d hs_first_us=%lld hs_end_us=%lld frames=%d stop=%s",
             o.hv_first, o.hv_end, o.match, o.hs_first, o.hs_end, o.frames, stop);
}
#else
#define deadline 0
#define expired() false
#endif

#ifdef ESP_PLATFORM
static void daemon_task(void *arg) {
    uint32_t flags;
    for (;;) ESP_ERROR_CHECK(usb_host_lib_handle_events(portMAX_DELAY, &flags));
}

#endif
// Both callbacks run inside usb_host_client_handle_events on the main task.
static void event(const usb_host_client_event_msg_t *msg, void *arg) {
    (void)arg;
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) address = msg->new_dev.address;
    else if (msg->dev_gone.dev_hdl == device) gone = true;
}

static void finished(usb_transfer_t *t) {
#ifdef JOB_RESPONSE
    completed_us = now_us();
#endif
    busy = false;
    ESP_LOGI("E2P", "ep=%02x status=%d bytes=%d", t->bEndpointAddress, t->status, t->actual_num_bytes);
}

int bulk(uint8_t ep, const char *data, int length) {
    transfer->device_handle = device;
    transfer->bEndpointAddress = ep;
    transfer->num_bytes = length;
    transfer->callback = finished;
    if (data) memcpy(transfer->data_buffer, data, length);
    ESP_LOGI("E2P", JOB " submit ep=%02x bytes=%d", ep, length);
    if (expired()) return WINDOW;
    if (usb_host_transfer_submit(transfer) != ESP_OK) return REJECTED;
    busy = true;
    TickType_t start = xTaskGetTickCount();
    bool failed = false;
    while (busy && !gone && (deadline ? !expired() : xTaskGetTickCount() - start < pdMS_TO_TICKS(3000))) {
        esp_err_t err = usb_host_client_handle_events(client, deadline ? 1 : pdMS_TO_TICKS(20));
        failed = deadline && err != ESP_OK && err != ESP_ERR_TIMEOUT;
        if (failed) break;
    }
    if (busy && !gone) {
        if (!deadline) ESP_LOGW("E2P", "USB timeout");
        esp_err_t halt = usb_host_endpoint_halt(device, ep);
        if (halt != ESP_OK) return -1;
        esp_err_t flush = usb_host_endpoint_flush(device, ep);
        // The transfer remains owned by the host until finished runs.
        if (deadline && !failed && flush == ESP_OK) return WINDOW;
    }
    if (failed || busy || gone || transfer->status != USB_TRANSFER_STATUS_COMPLETED) return -1;
#ifndef JOB_RESPONSE
    if (!data)
        ESP_LOGI("E2P", JOB " ~HS framed=%d", hs_framed(transfer->data_buffer, transfer->actual_num_bytes));
#endif
    return transfer->actual_num_bytes;
}

#ifdef ESP_PLATFORM
static bool claim(Printer *p) {
    usb_device_info_t info;
    const usb_config_desc_t *cfg;
    return usb_host_device_info(device, &info) == ESP_OK &&
           zd421((const uint8_t *)info.str_desc_product) &&
           usb_host_get_active_config_descriptor(device, &cfg) == ESP_OK &&
           select_printer(p, (const uint8_t *)cfg, cfg->wTotalLength) &&
           usb_host_interface_claim(client, device, p->interface, 0) == ESP_OK;
}

void app_main(void) {
    Printer printer = {0};
    nvs_handle_t store;
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(nvs_open("chalkcut_e2p", NVS_READWRITE, &store));
    ESP_ERROR_CHECK(gpio_config(&(gpio_config_t){.pin_bit_mask = 1, .mode = GPIO_MODE_INPUT,
                                               .pull_up_en = GPIO_PULLUP_ENABLE}));
    ESP_ERROR_CHECK(usb_host_install(&(usb_host_config_t){.intr_flags = ESP_INTR_FLAG_LEVEL1}));
    usb_host_client_config_t config = {.max_num_event_msg = 5, .async.client_event_callback = event};
    ESP_ERROR_CHECK(usb_host_client_register(&config, &client));
    ESP_ERROR_CHECK(usb_host_transfer_alloc(256, 0, &transfer));
    if (xTaskCreate(daemon_task, "host", 4096, NULL, 5, NULL) != pdPASS) abort();
    for (;;) {
        usb_host_client_handle_events(client, pdMS_TO_TICKS(20));
        if (busy) continue;
        if (gone) {
            ESP_ERROR_CHECK(usb_host_interface_release(client, device, printer.interface));
            ESP_ERROR_CHECK(usb_host_device_close(client, device));
            device = NULL;
            gone = false;
            ESP_LOGI("E2P", "detached");
        }
        if (address && !device) {
            uint8_t next = address;
            address = 0;
            if (usb_host_device_open(client, next, &device) != ESP_OK) continue;
            if (!claim(&printer)) {
                ESP_LOGW("E2P", "unsupported or claim failed");
                ESP_ERROR_CHECK(usb_host_device_close(client, device));
                device = NULL;
                continue;
            }
            ESP_LOGI("E2P", JOB " ZD421 ready iface=%d in=%02x out=%02x", printer.interface, printer.in, printer.out);
        }
        if (!device) continue;
        bool pressed = !gpio_get_level(GPIO_NUM_0);
        if (pressed && printer.armed)
            ESP_LOGI("E2P", JOB " request heap=%lu", (unsigned long)esp_get_free_heap_size());
        Result result = button(&printer, pressed, store, JOB);
        if (result != IDLE)
            ESP_LOGI("E2P", JOB " %s heap=%lu min_heap=%lu", result == NOT_SENT ? "not sent" : "unknown",
                     (unsigned long)esp_get_free_heap_size(), (unsigned long)esp_get_minimum_free_heap_size());
    }
}
#endif
