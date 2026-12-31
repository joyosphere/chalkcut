#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "station_serial.h"

typedef int usb_host_client_handle_t, TickType_t;
enum { ESP_ERR_TIMEOUT = 99, USB_TRANSFER_STATUS_COMPLETED = 0, portTICK_PERIOD_MS = 10 };
typedef struct transfer {
    int device_handle, bEndpointAddress, num_bytes, actual_num_bytes, status;
    size_t data_buffer_size;
    unsigned char data_buffer[256];
    void (*callback)(struct transfer *);
} usb_transfer_t;
static usb_transfer_t in, out, *rx, *tx;
static int64_t us;
static int64_t esp_timer_get_time(void) { return ++us; }
#define usb_host_endpoint_halt(d, e) ((void)(d), ESP_OK)
#define usb_host_endpoint_flush(d, e) ((void)(d), ESP_OK)
static int usb_host_transfer_submit(usb_transfer_t *);
static int usb_host_client_handle_events(int, int);
#include <station_usb.c>

#define HS(e,w) "\002030," e ",0,0812,00" w ",0,0,0,000,0,0,0\003\r\n" \
    "\002000,0,0,0,0,2,0,0,00000000,1,000\003\r\n\0020000,0\003\r\n"
#define CLEAN HS("0","0")
static char id[] = "01a2b378-bb04-7072-91df-cfcf6d1aa32c", hv[44];
static const char *answer, *bytes, *scenario;
static unsigned opens, reads, cycles, reports, queries, printed, restarts, waits, ready;
static bool online = true;
static bool connected(void) { return online && !station_port.gone; }
static void open_host(void) { opens++; station_port = (StationPort){1, &in, &out, false}; }
static bool read_byte(uint8_t *b) { *b = "AB"[reads++]; return true; }
bool station_provision_read(StationSettings *s) {
    *s = (StationSettings){"fake", "fake-pass", "fake.invalid", 443};
    return true;
}
static int address = 1, devices;
typedef struct { int num_devices; } usb_host_lib_info_t;
#define usb_host_lib_info(p) ((p)->num_devices = devices, ESP_OK)
#include "station_trial.h"

static int usb_host_transfer_submit(usb_transfer_t *t) {
    if (t == &in) { assert(!rx); rx = t; return ESP_OK; }
    if (t->num_bytes == 3 && !memcmp(t->data_buffer, "~HS", 3)) { queries++; bytes = answer; }
    else {
        if (!strcmp(scenario, "refused")) return -1;
        printed += t->num_bytes;
        snprintf(hv, sizeof hv, "JOB[%s]\r\n", id);
        bytes = !strcmp(scenario, "unknown") ? NULL : hv;
    }
    tx = t;
    return ESP_OK;
}
static int usb_host_client_handle_events(int c, int ticks) {
    assert(c == 1);
    us += ticks * 10000;
    if (tx) { tx->actual_num_bytes = tx->num_bytes; tx->callback(tx); tx = NULL; }
    else if (rx && bytes && *bytes) {
        rx->actual_num_bytes = strlen(bytes) > 64 ? 64 : (int)strlen(bytes);
        memcpy(rx->data_buffer, bytes, rx->actual_num_bytes);
        bytes += rx->actual_num_bytes;
        rx->callback(rx); rx = NULL;
    } else { us++; return ESP_ERR_TIMEOUT; }
    return ESP_OK;
}
static bool yes(void) { return true; }
static bool start(const char *s, const char *p) { return s && p; }
static void log_line(const char *line) {
    assert(*line);
    waits += !strcmp(line, "waiting for printer");
    ready += !strcmp(line, "printer ready");
}
static const char *fail(char *line, size_t n) { assert(n && *line); return "storage failed"; }
static const StationMarker marker = {"trial", "001101100111110100001010011101101000"};
bool station_net_ready(void) { return true; }
esp_err_t station_token_read(char *s) { (void)s; return ESP_ERR_INVALID_ARG; }
TrialResult station_claim(StationServer server, StationClaim *claim) {
    assert(server.host && server.port);
    cycles++;
    claim->length = snprintf(claim->bytes, sizeof claim->bytes,
        "{\"jobId\":\"%s\",\"markerBits\":\"%s\",\"dictionaryVersion\":\"trial\"}", id, marker.marker_bits);
    return TRIAL_BODY;
}
TrialResult station_report(StationServer server, const char *job, size_t n) {
    assert(server.host && n == 36 && !strcmp(job, id)); reports++; return TRIAL_RECORDED;
}
static CycleResult result;
static CycleResult cycle(const char *host, unsigned short port, bool *entered) {
    static CycleBuffer buf;
    return result = station_adapter_cycle(&station_usb, (StationServer){host, NULL, port}, &marker, 1, &buf, entered);
}
static void restart(void) { restarts++; }
static const StationLoopIO hooks = {restart, fail, settings, yes, start, yes, esp_timer_get_time, cycle, log_line};

static void tick(void) {
    unsigned start_count = restarts;
    for (int i = 0; i < 10 && start_count == restarts; i++) {
        if (station_port.client) usb_host_client_handle_events(1, 0);
        step(&hooks);
    }
}
static void reboot(void) {
    memset(&io, 0, sizeof io);
    station_port = (StationPort){0};
    station_usb.last = 0;
    loop = (StationLoop){0};
    rx = tx = NULL;
    in.num_bytes = 64; out.data_buffer_size = 256;
    printer_ready = false;
}
int main(int argc, char **argv) {
    assert(argc == 2);
    scenario = argv[1];
    reboot();
    if (!strcmp(scenario, "stuck") || !strcmp(scenario, "late_device") || !strcmp(scenario, "enumerated")) {
        online = false;
        address = 0;
        if (!strcmp(scenario, "late_device")) {
            step(&hooks); us += 180000000; step(&hooks);
            devices = 1; step(&hooks);
            devices = 0; us += 2000000; step(&hooks);
            assert(!restarts);
        }
        devices = 1;
        int64_t start = us;
        step(&hooks);
        us = start + 2999999; step(&hooks);
        assert(!restarts);
        if (!strcmp(scenario, "enumerated")) address = 1;
        us = start + 3000000; step(&hooks);
        assert(restarts == (address ? 0u : 1u) && !cycles);
        return 0;
    }
    if (!strcmp(argv[1], "retry")) {
        for (int i = 0; i < STATION_SERIAL_CAPACITY; i++) assert(station_serial_push(&serial,'x'));
        input(2,false);
        assert(reads == 1 && waiting == 2);
        step(&hooks); step(&hooks); input(0,false);
        assert(reads == 2 && !waiting && serial.bytes[0] == 'A' && serial.bytes[1] == 'B');
        return 0;
    }
    if (!strcmp(scenario, "storage")) {
        assert(station_serial_push(&serial,'\n'));
        tick(); assert(loop.stopped && !cycles); return 0;
    }
    if (!strcmp(scenario, "loss")) { input(1,true); tick(); assert(!reads && !cycles); return 0; }
    if (!strcmp(scenario, "boot")) {
        online = false;
        for (int i = 0; i < 4; ++i) { tick(); us += STATION_POLL_US; }
        assert(opens == 1 && !loop.started && !cycles && !queries && !restarts && waits == 1);
        online = true;
    }
    if (!strcmp(scenario, "silence") || !strcmp(scenario, "error") || !strcmp(scenario, "pending")) {
        answer = !strcmp(scenario, "error") ? HS("1","0") : !strcmp(scenario, "pending") ? HS("0","1") : NULL;
        for (unsigned i = 1; i <= 4; i++, us += STATION_POLL_US) {
            tick();
            assert(!cycles && !printed && !restarts && queries == i && waits == 1 && !ready);
        }
    }
    if (!strcmp(scenario, "late")) {
        answer = HS("1","0"); tick();
        bytes = "JOB[01a2b378-bb04-7072-91df-cfcf6d1aa32b]\r\n"; tick();
        assert(!*bytes && !cycles && !restarts && queries == 1);
        us += STATION_POLL_US;
    }
    answer = CLEAN; tick();
    if (!strcmp(scenario, "silence") || !strcmp(scenario, "error") ||
        !strcmp(scenario, "pending") || !strcmp(scenario, "late")) {
        assert(restarts == 1 && !cycles); reboot(); tick();
    }
    if (!strcmp(scenario, "clean")) assert(ready == 1 && printed == STATION_LABEL_SIZE && queries == 2);
    if (!strcmp(scenario, "duplicate")) {
        reboot(); tick();
        assert(cycles == 2 && reports == 1 && printed == STATION_LABEL_SIZE && restarts == 1);
        return 0;
    }
    if (!strcmp(scenario, "disconnect")) { station_port.gone = true; tick(); }
    if (!strcmp(scenario, "unknown") || !strcmp(scenario, "refused") || !strcmp(scenario, "disconnect")) {
        assert(restarts == 1 && reports == 1 && cycles == 1);
        unsigned before = printed;
        reboot(); answer = NULL;
        for (int i = 0; i < 4; ++i) { tick(); us += STATION_POLL_US; }
        assert(restarts == 1 && cycles == 1 && printed == before);
        answer = CLEAN; scenario = "next"; id[35] = 'd'; tick();
        assert(restarts == 2 && cycles == 1);
        reboot(); tick();
        assert(cycles == 2 && reports == 2 && printed == before + STATION_LABEL_SIZE);
        assert(ready == 2 && result.outcome == CYCLE_CANDIDATE);
        return 0;
    }
    assert(ready == 1 && reports == 1 && printed == STATION_LABEL_SIZE && result.outcome == CYCLE_CANDIDATE);
}
