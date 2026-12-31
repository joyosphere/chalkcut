#include "station_serial.h"
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <string.h>

static int tests, failures;
#define CHECK(name, expr) do { tests++; if (!(expr)) { failures++; \
    fprintf(stderr, "%s:%d " #name ": " #expr "\n", __FILE__, __LINE__); } } while (0)

static StationSerial serial;
static StationLoop loop;
enum { STREAM = 3 * STATION_SERIAL_CAPACITY };
static int bytes[STREAM + 3];
static size_t calls, lines;
static bool cycling, accepted, full, nested, unexpected, racing;

static void log_line(const char *line) {
    lines++;
    if (strcmp(line, "safe")) unexpected = true;
}

static const StationLoopIO io = {.log = log_line};
static void step(void) { station_serial_step(&serial, &loop, &io); }

// Observe the exact sequence at the loop interface, including -1.
void station_loop_step(StationLoop *owner, const StationLoopIO *hooks, int byte) {
    if (owner->busy) { nested = true; return; }
    if (racing && byte == -1) return;
    if (calls < sizeof bytes / sizeof *bytes) bytes[calls] = byte;
    calls++;
    if (cycling) {
        owner->busy = true;
        accepted = true;
        for (size_t i = 0; i < STATION_SERIAL_CAPACITY; i++)
            if (!station_serial_push(&serial, (uint8_t)i)) accepted = false;
        full = !station_serial_push(&serial, 17);
        step();
        owner->busy = false;
    }
    if (byte == '\n') hooks->log("safe");
}

static void during_cycle(void) {
    // Cross the counter wrap as well as the end of the byte array.
    atomic_init(&serial.read, UINT32_MAX - 7);
    atomic_init(&serial.written, UINT32_MAX - 7);
    memset(serial.bytes, 1, sizeof serial.bytes);
    cycling = true;
    step();
    cycling = false;
    CHECK(idle, calls == 1 && bytes[0] == -1);
    CHECK(cycle_capacity, accepted && STATION_SERIAL_CAPACITY >= 20 * 960);
    CHECK(backpressure, full && !nested && !station_serial_push(&serial, 17));
    step();
    CHECK(retry_same_byte, station_serial_push(&serial, 17));
    for (size_t i = 0; i < STATION_SERIAL_CAPACITY; i++) step();
    bool ordered = calls == STATION_SERIAL_CAPACITY + 2;
    for (size_t i = 0; i < STATION_SERIAL_CAPACITY; i++)
        if (bytes[i + 1] != (uint8_t)i) ordered = false;
    CHECK(cycle_order, ordered && bytes[STATION_SERIAL_CAPACITY + 1] == 17);
    CHECK(no_echo, !unexpected && lines == STATION_SERIAL_CAPACITY / 256);
    CHECK(wiped, !memcmp(serial.bytes, (uint8_t[STATION_SERIAL_CAPACITY]){0}, sizeof serial.bytes));
    step();
    CHECK(drained, calls == STATION_SERIAL_CAPACITY + 3 && bytes[calls - 1] == -1);
}

static atomic_bool refused, done;

static void *producer(void *unused) {
    (void)unused;
    for (size_t i = 0; i < STREAM; i++)
        while (!station_serial_push(&serial, (uint8_t)(i + 1))) {
            atomic_store(&refused, true);
            sched_yield();
        }
    atomic_store(&done, true);
    return NULL;
}

static void concurrent(void) {
    calls = 0;
    racing = true;
    pthread_t thread;
    void *result;
    if (pthread_create(&thread, NULL, producer, NULL)) { CHECK(start_thread, false); return; }
    while (!atomic_load(&refused) && !atomic_load(&done)) sched_yield();
    while (!atomic_load(&done)) step();
    if (pthread_join(thread, &result)) { CHECK(join_thread, false); return; }
    for (size_t i = 0; i < STATION_SERIAL_CAPACITY; i++) step();
    CHECK(concurrent_retry, atomic_load(&refused) && calls == STREAM);
    bool ordered = calls == STREAM;
    for (size_t i = 0; i < STREAM; i++)
        if (bytes[i] != (uint8_t)(i + 1)) ordered = false;
    CHECK(concurrent_order, !result && ordered);
}

int main(void) {
    during_cycle();
    concurrent();
    fprintf(stderr, "%d checks, %d failures\n", tests, failures);
    return failures != 0;
}
