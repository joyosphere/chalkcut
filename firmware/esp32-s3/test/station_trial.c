#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "station_serial.h"

typedef int usb_host_client_handle_t, TickType_t;
enum { ESP_ERR_TIMEOUT = 99, USB_TRANSFER_STATUS_COMPLETED = 0, portTICK_PERIOD_MS = 10 };
typedef struct transfer {
    void *device_handle;
    int bEndpointAddress, num_bytes, actual_num_bytes, status;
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
static bool connected(void) { return online && station_port.in && station_port.out && !station_port.gone; }
static void open_host(void) { opens++; station_port.client = 1; }
static bool read_byte(uint8_t *b) { *b = "AB"[reads++]; return true; }
bool station_provision_read(StationSettings *s) {
    *s = (StationSettings){"fake", "fake-pass", "fake.invalid", 443};
    return true;
}
#include "trial.h"
enum { ESP_ERR_NOT_FOUND = 100, USB_HOST_CLIENT_EVENT_NEW_DEV };
typedef struct {
    int event;
    struct { uint8_t address; } new_dev;
    struct { void *dev_hdl; } dev_gone;
} usb_host_client_event_msg_t;
typedef struct { const uint8_t *str_desc_product; } usb_device_info_t;
typedef struct { int wTotalLength; } usb_config_desc_t;
static const usb_config_desc_t config = {1};
typedef void *usb_device_handle_t;
static uint8_t arrival, handles[3];
static int devices, attempts, closed, open_error, claim_error;
static int usb_host_device_open(int client, uint8_t addr, void **handle) {
    assert(client == 1 && addr && addr < sizeof handles);
    attempts++;
    if (open_error) return open_error;
    *handle = &handles[addr];
    return ESP_OK;
}
#define usb_host_device_info(d, i) ((i)->str_desc_product = handles, ESP_OK)
#define zd421(product) ((product) == handles)
#define usb_host_get_active_config_descriptor(d, c) (*(c) = &config, ESP_OK)
#define select_printer(p, c, n) ((p)->in_mps = 64, (n) == 1)
#define usb_host_interface_claim(c, d, i, a) (claim_error)
#define usb_host_device_close(c, d) (assert((d) == &handles[1]), closed++, ESP_OK)
static int usb_host_transfer_alloc(int n, int flags, usb_transfer_t **transfer) {
    assert(!flags && (n == 64 || n == 256));
    *transfer = n == 256 ? &out : &in;
    return ESP_OK;
}
typedef struct { int num_devices; } usb_host_lib_info_t;
#define usb_host_lib_info(p) ((p)->num_devices = devices, ESP_OK)
#include "station_trial.h"

typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portENTER_CRITICAL(p) ((void)(p))
#define portEXIT_CRITICAL(p) ((void)(p))
static unsigned station_net_ip(void) { return 1; }
#include "station_light.h"
static bool failed_print(void) { return !strcmp(scenario, "refused") || !strcmp(scenario, "observed_error"); }
static unsigned flashes;
static void flash(void) { flashes++; light_attempt(); }
static int usb_host_transfer_submit(usb_transfer_t *t) {
    if (t == &in) { assert(!rx); rx = t; return ESP_OK; }
    if (t->num_bytes == 3 && !memcmp(t->data_buffer, "~HS", 3)) { queries++; bytes = answer; }
    else {
        if (!strcmp(scenario, "clean") || !strcmp(scenario, "refused")) assert(flashes == 1);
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
    if (arrival) {
        event(&(usb_host_client_event_msg_t){.event = USB_HOST_CLIENT_EVENT_NEW_DEV,
                                             .new_dev.address = arrival}, NULL);
        arrival = 0;
        return ESP_OK;
    }
    if (tx) { tx->actual_num_bytes = tx->num_bytes; tx->callback(tx); tx = NULL; }
    else if (rx && bytes && *bytes) {
        rx->actual_num_bytes = strlen(bytes) > 64 ? 64 : (int)strlen(bytes);
        memcpy(rx->data_buffer, bytes, rx->actual_num_bytes);
        bytes += rx->actual_num_bytes;
        rx->callback(rx); rx = NULL;
    } else return ESP_ERR_TIMEOUT;
    return ESP_OK;
}
static bool yes(void) { return true; }
static bool start(const char *s, const char *p) { return s && p; }
static char verdict[128];
static void log_line(const char *line) {
    assert(*line);
    if (strstr(line, " id=")) {
        assert(strlen(line) < sizeof verdict);
        strcpy(verdict, line);
    }
    waits += !strcmp(line, "waiting for printer");
    ready += !strcmp(line, "printer ready");
}
static void check_verdict(const char *outcome) {
    char expected[128];
    snprintf(expected, sizeof expected, "%s id=%s recorded=1 entered=1", outcome, id);
    assert(!strcmp(verdict, expected));
}
static const char *fail(char *line, size_t n) { assert(n && *line); return "storage failed"; }
static const StationMarker marker = {"trial", "001101100111110100001010011101101000"};
bool station_net_ready(void) { return true; }
esp_err_t station_token_read(char *s) { (void)s; return ESP_ERR_INVALID_ARG; }
TrialResult station_claim(StationServer server, StationClaim *claim) {
    assert(server.host && server.port);
    if (failed_print()) {
        light_result(1, (CycleResult){.outcome=CYCLE_NO_JOB});
        us += 5000000;
        answer = HS("1","0");
    }
    cycles++;
    claim->length = snprintf(claim->bytes, sizeof claim->bytes,
        "{\"jobId\":\"%s\",\"markerBits\":\"%s\",\"dictionaryVersion\":\"trial\"}", id, marker.marker_bits);
    return TRIAL_BODY;
}
TrialResult station_report(StationServer server, const char *job, size_t n) {
    if (failed_print()) {
        enum Color immediate = light_color(us);
        assert(us > 5000000 && us < 6000000);
        us = 9400000; // Still reporting, inside the old heartbeat window.
        assert(light_color(us) == PURPLE && immediate == RED);
    }
    if (!strcmp(scenario, "clean")) assert(light_color(us) != RED);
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
        step(&hooks);
    }
}
static void reboot(void) {
    memset(&io, 0, sizeof io);
    station_port = (StationPort){0};
    device = NULL;
    address = 0;
    arrival = 1;
    station_usb.last = 0;
    loop = (StationLoop){0};
    rx = tx = NULL;
    in.num_bytes = 64; out.data_buffer_size = 256;
    printer_ready = false;
}
int main(int argc, char **argv) {
    assert(argc == 2);
    scenario = argv[1];
    station_usb.attempt = flash;
    station_usb.failed = light_failed;
    reboot();
    if (!strcmp(scenario, "gone_before_open") || !strcmp(scenario, "missing_before_open") ||
        !strcmp(scenario, "gone_at_claim") || !strcmp(scenario, "invalid_open")) {
        if (!strcmp(scenario, "gone_at_claim")) claim_error = ESP_ERR_INVALID_STATE;
        else if (!strcmp(scenario, "invalid_open")) open_error = ESP_ERR_INVALID_ARG;
        else open_error = !strcmp(scenario, "gone_before_open") ? ESP_ERR_INVALID_STATE : ESP_ERR_NOT_FOUND;
        answer = CLEAN;
        tick();
        if (claim_error) event(&(usb_host_client_event_msg_t){.dev_gone.dev_hdl = &handles[1]}, NULL);
        us += STATION_POLL_US;
        tick();
        assert(attempts == 1 && !restarts && !cycles && !queries && !printed);
        open_error = claim_error = ESP_OK;
        arrival = 2;
        tick();
        if (!strcmp(scenario, "invalid_open")) {
            assert(loop.stopped && attempts == 1 && !cycles);
            return 0;
        }
        assert(!restarts && ready == 1 && cycles == 1 && reports == 1 && printed == STATION_LABEL_SIZE);
        assert(attempts == 2 && device == &handles[2] && closed == !strcmp(scenario, "gone_at_claim"));
        us += STATION_POLL_US;
        tick(); // Same job ID on the next poll.
        assert(cycles == 2 && reports == 1 && printed == STATION_LABEL_SIZE);
        return 0;
    }
    if (!strcmp(scenario, "stuck") || !strcmp(scenario, "late_device") || !strcmp(scenario, "enumerated")) {
        online = false;
        arrival = 0;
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
        if (!strcmp(scenario, "enumerated")) arrival = 1;
        us = start + 3000000; step(&hooks);
        assert(restarts == (!strcmp(scenario, "enumerated") ? 0u : 1u) && !cycles);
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
    if (!strcmp(scenario, "clean")) {
        assert(ready == 1 && printed == STATION_LABEL_SIZE && queries == 2);
        check_verdict("candidate");
    }
    if (!strcmp(scenario, "refused")) check_verdict("not sent");
    if (!strcmp(scenario, "observed_error")) {
        check_verdict("unknown");
        assert(restarts == 1 && reports == 1 && printed == STATION_LABEL_SIZE && queries == 2);
        return 0;
    }
    if (!strcmp(scenario, "unknown")) check_verdict("unknown");
    if (!strcmp(scenario, "duplicate")) {
        reboot(); tick();
        assert(flashes == 1);
        assert(cycles == 2 && reports == 1 && printed == STATION_LABEL_SIZE && restarts == 1);
        return 0;
    }
    if (!strcmp(scenario, "disconnect")) {
        event(&(usb_host_client_event_msg_t){.dev_gone.dev_hdl = device}, NULL);
        assert(station_port.gone && !printer_ready);
        tick();
    }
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
