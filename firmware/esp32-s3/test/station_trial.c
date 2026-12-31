#include <assert.h>
#include <string.h>
#include "station_serial.h"

static unsigned opens, reads, cycles;
static bool held, online = true;
static bool connected(void) { return online; }
static void open_host(void) { opens++; }
static bool read_byte(uint8_t *b) { *b = "AB"[reads++]; return true; }
bool station_provision_read(StationSettings *s) {
    *s = (StationSettings){"fake", "fake-pass", "fake.invalid", 443};
    return true;
}
#include "station_trial.h"

static bool check(void) { return held; }
static bool yes(void) { return true; }
static bool start(const char *s, const char *p) { return s && p; }
static int64_t now(void) { return 0; }
static void log_line(const char *line) { assert(*line); }
static const char *fail(char *line, size_t n) { assert(n && *line); return "storage failed"; }
static CycleResult cycle(const char *host, unsigned short port, bool *entered) {
    assert(host && port && !*entered);
    cycles++;
    return (CycleResult){.outcome=CYCLE_NO_JOB};
}
static const StationLoopIO io = {check, fail, settings, yes, start, yes, now, cycle, log_line};

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "retry")) {
        for (int i = 0; i < STATION_SERIAL_CAPACITY; i++) assert(station_serial_push(&serial,'x'));
        input(2,false);
        assert(reads == 1 && waiting == 2);
        step(&io); step(&io); input(0,false);
        assert(reads == 2 && !waiting && serial.bytes[0] == 'A' && serial.bytes[1] == 'B');
        return 0;
    }
    held = !strcmp(argv[1], "held");
    if (!strcmp(argv[1], "storage")) assert(station_serial_push(&serial,'\n'));
    if (!strcmp(argv[1], "loss")) { input(1,true); step(&io); assert(!reads && !loop.checked); return 0; }
    step(&io); step(&io);
    assert(!loop.started && !cycles && !opens);
    for (int ms = 0; ms <= 500; ms += 10) sample(ms >= 200 && ms < 300, ms * 1000);
    online = false;
    step(&io); step(&io);
    assert(!loop.started && !cycles);
    online = true;
    step(&io); step(&io);
    if (held || !strcmp(argv[1], "storage")) assert(loop.stopped && !cycles && !opens);
    else assert(opens == 1 && cycles == 1);
}
