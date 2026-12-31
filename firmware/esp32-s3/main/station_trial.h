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

static void step(const StationLoopIO *io) {
    if (lost) return;
    if (!station_port.client && !loop.stopped) {
        open_host();
        io->log("waiting for printer");
    }
    if (station_port.gone) { io->restart(); return; }
    if (!printer_ready && connected() && station_usb_ready(io->restart)) {
        printer_ready = true;
        io->log("printer ready");
    }
    station_serial_step(&serial, &loop, io);
}
