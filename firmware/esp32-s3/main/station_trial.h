#pragma once
#include "station_boot.h"
#include "station_serial.h"

static StationBoot boot;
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

static void sample(bool pressed, int64_t now) {
    if (station_boot_sample(&boot, pressed, now) && !loop.stopped && !lost) open_host();
}

static bool settings(StationSettings *s) {
    return station_boot_confirmed(&boot) && connected() && !lost && station_provision_read(s);
}

static void step(const StationLoopIO *io) {
    if (!lost) station_serial_step(&serial, &loop, io);
}
