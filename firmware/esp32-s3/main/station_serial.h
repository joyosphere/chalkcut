#pragma once
#include <stdatomic.h>
#include "station_loop.h"

// Zero once in static storage. Exactly one producer and one loop owner.
// 32768 bytes from empty, 8N1: ~34.1 s at 9600 baud, ~2.84 s at 115200.
// The caller must size upstream storage for its actual baud rate and stalls.
enum { STATION_SERIAL_CAPACITY = 32768 };
typedef struct {
    _Atomic uint32_t read, written;
    uint8_t bytes[STATION_SERIAL_CAPACITY];
} StationSerial;

// Producer: false means full. Keep this byte and retry it before any later
// byte. If the upstream driver lost input, stop processing until reboot.
bool station_serial_push(StationSerial *serial, uint8_t byte);

// Owner: call even before BOOT confirmation (gate network and USB separately).
// Deliver the oldest byte or -1 if empty. No echo. A nested call consumes nothing.
void station_serial_step(StationSerial *serial, StationLoop *loop, const StationLoopIO *io);
