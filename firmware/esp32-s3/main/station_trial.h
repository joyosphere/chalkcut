#pragma once
#include "station_serial.h"

static usb_device_handle_t device;
static uint8_t address;
static atomic_bool printer_ready;
static StationLoop loop;
static StationSerial serial;
static atomic_bool lost;
static size_t waiting; // Producer only, including the refused byte.

static void input(size_t count, bool fault) {
    static bool retry;
    static uint8_t byte;
    if (fault) { lost = true; return; }
    waiting += count;
    while (waiting) {
        if (!retry && !read_byte(&byte)) { lost = true; return; }
        retry = !station_serial_push(&serial, byte);
        if (retry) return;
        --waiting;
    }
}

static bool settings(StationSettings *s) {
    return printer_ready && !lost && station_provision_read(s);
}

// A warm restart can leave the first USB control transfer unanswered.
static bool enumeration_stuck(void) {
    static int64_t deadline;
    usb_host_lib_info_t info;
    if (address || usb_host_lib_info(&info) != ESP_OK || !info.num_devices) {
        deadline = 0;
        return false;
    }
    int64_t now = esp_timer_get_time();
    if (!deadline) deadline = now + 3000000;
    return now >= deadline;
}

static void event(const usb_host_client_event_msg_t *msg, void *arg) {
    (void)arg;
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) address = msg->new_dev.address;
    else if (msg->dev_gone.dev_hdl == device) {
        printer_ready = false;
        station_port.gone = true;
    }
}

// False stops polling. A vanished device can wait for the next NEW_DEV.
static bool handle_discovery(void) {
    Printer p = {0};
    usb_device_info_t info;
    const usb_config_desc_t *cfg;
    StationPort *port = &station_port;
    esp_err_t err = usb_host_device_open(port->client, address, &device);
    // An address can expire before open. Only opened devices get DEV_GONE.
    if (err == ESP_ERR_NOT_FOUND || err == ESP_ERR_INVALID_STATE) {
        address = 0;
        return true;
    }
    if (err != ESP_OK || usb_host_device_info(device, &info) != ESP_OK ||
        !zd421((const uint8_t *)info.str_desc_product) ||
        usb_host_get_active_config_descriptor(device, &cfg) != ESP_OK ||
        !select_printer(&p, (const uint8_t *)cfg, cfg->wTotalLength)) return false;
    err = usb_host_interface_claim(port->client, device, p.interface, 0);
    if (err == ESP_ERR_INVALID_STATE && usb_host_device_close(port->client, device) == ESP_OK) {
        device = NULL;
        address = 0;
        return true;
    }
    if (err != ESP_OK || usb_host_transfer_alloc(256, 0, &port->out) != ESP_OK ||
        usb_host_transfer_alloc(p.in_mps, 0, &port->in) != ESP_OK) return false;
    port->in->device_handle = port->out->device_handle = device;
    port->in->bEndpointAddress = p.in;
    port->in->num_bytes = p.in_mps;
    port->out->bEndpointAddress = p.out;
    return true;
}

static void step(const StationLoopIO *io) {
    if (lost) return;
    if (station_port.client && !loop.stopped) {
        esp_err_t err = usb_host_client_handle_events(station_port.client, 0);
        if (err != ESP_OK && err != ESP_ERR_TIMEOUT) loop.stopped = true;
    } else if (!loop.stopped) {
        open_host();
        io->log("waiting for printer");
    }
    if (station_port.gone || (!loop.stopped && enumeration_stuck())) { io->restart(); return; }
    if (!loop.stopped && address && !device && !handle_discovery()) loop.stopped = true;
    if (!printer_ready && connected() && station_usb_ready(io->restart)) {
        printer_ready = true;
        io->log("printer ready");
    }
    station_serial_step(&serial, &loop, io);
}
