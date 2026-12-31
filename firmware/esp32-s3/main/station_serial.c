#include "station_serial.h"

// Unsigned distance and slot indices stay consistent across counter wrap.
_Static_assert((STATION_SERIAL_CAPACITY & (STATION_SERIAL_CAPACITY - 1)) == 0, "power of two");

bool station_serial_push(StationSerial *serial, uint8_t byte) {
    uint32_t written = atomic_load_explicit(&serial->written, memory_order_relaxed);
    uint32_t read = atomic_load_explicit(&serial->read, memory_order_acquire);
    if (written - read == STATION_SERIAL_CAPACITY) return false;
    serial->bytes[written % STATION_SERIAL_CAPACITY] = byte;
    atomic_store_explicit(&serial->written, written + 1, memory_order_release);
    return true;
}

void station_serial_step(StationSerial *serial, StationLoop *loop, const StationLoopIO *io) {
    if (loop->busy) return;
    uint32_t read = atomic_load_explicit(&serial->read, memory_order_relaxed);
    int byte = -1;
    if (read != atomic_load_explicit(&serial->written, memory_order_acquire)) {
        volatile uint8_t *slot = &serial->bytes[read % STATION_SERIAL_CAPACITY];
        byte = *slot;
        *slot = 0;
        atomic_store_explicit(&serial->read, read + 1, memory_order_release);
    }
    station_loop_step(loop, io, byte);
}
