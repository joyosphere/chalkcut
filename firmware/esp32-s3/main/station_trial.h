#pragma once
#include "station_serial.h"

static bool printer_ready;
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

static void step(const StationLoopIO *io) {
    if (lost) return;
    if (!station_port.client && !loop.stopped) {
        open_host();
        io->log("waiting for printer");
    }
    if (station_port.gone || (!loop.stopped && enumeration_stuck())) { io->restart(); return; }
    if (!printer_ready && connected() && station_usb_ready(io->restart)) {
        printer_ready = true;
        io->log("printer ready");
    }
    station_serial_step(&serial, &loop, io);
}
