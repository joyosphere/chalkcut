#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "trial.h"
#include "video.c"

typedef int esp_err_t, usb_host_client_handle_t, usb_device_handle_t;
typedef uint32_t TickType_t;
enum { ESP_ERR_TIMEOUT = 1, USB_HOST_CLIENT_EVENT_NEW_DEV, USB_HOST_CLIENT_EVENT_DEV_GONE };
enum { USB_TRANSFER_STATUS_COMPLETED, REJECT, FAIL, GONE, SERVICE, HALT, FLUSH, FIRST, SHORT };
typedef struct {
    int event;
    struct { int address; } new_dev;
    struct { int dev_hdl; } dev_gone;
} usb_host_client_event_msg_t;
typedef struct usb_transfer {
    int device_handle, bEndpointAddress, num_bytes, status, actual_num_bytes;
    size_t data_buffer_size;
    uint8_t data_buffer[256];
    void (*callback)(struct usb_transfer *);
} usb_transfer_t;

typedef struct { int offset; const char *bytes; } Packet;
static const Packet *next;
static int fault, reads, writes, halts, flushes, warnings, errors;
static int64_t first_out, last_out, status_out, stopped;
static int markers_at_submit, markers_at_read;
static bool saved;
static char logline[512];

#define xTaskGetTickCount() ((TickType_t)(now / 10000))
#define ESP_LOGW(...) (++warnings)
#define ESP_LOGI(tag, ...) do { if (!strcmp(tag, "E2V")) { \
    stopped = now; \
    snprintf(logline + strlen(logline), sizeof logline - strlen(logline), __VA_ARGS__); \
    } else if (!strcmp(tag, "E2M")) snprintf(result, sizeof result, __VA_ARGS__); } while (0)
int nvs_get_str(int s, const char *k, char *v, size_t *n) {
    assert(!s && !strcmp(k, ATTEMPT) && !v && n);
    return saved ? ESP_OK : ESP_ERR_NVS_NOT_FOUND;
}
int nvs_set_str(int s, const char *k, const char *v) {
    assert(!s && !strcmp(k, ATTEMPT) && !strcmp(v, JOB));
    return 0;
}
int nvs_commit(int s) { assert(!sent && !saved); saved = true; return s; }
static int halted_ep, flushed_ep;
#define usb_host_endpoint_halt(d, ep) ((void)(d), halted_ep = (ep), ++halts, fault == HALT)
#define usb_host_endpoint_flush(d, ep) ((void)(d), flushed_ep = (ep), ++flushes, fault == FLUSH)
int usb_host_client_handle_events(int, TickType_t);
int usb_host_transfer_submit(usb_transfer_t *t) {
    assert(saved);
    if (t->bEndpointAddress == 1) {
        if (!writes++) { first_out = now; markers_at_submit = logged; }
        return fault == FIRST ? REJECT : ESP_OK;
    }
    markers_at_read = logged;
    assert(t->bEndpointAddress == 0x81 && t->num_bytes == 64 && ++reads < 20);
    assert(now < status_out + 3000000);
    return fault == REJECT;
}

#include "../main/main.c"

int usb_host_client_handle_events(int c, TickType_t ticks) {
    assert(c == client && ticks > 0);
    int64_t wake = (xTaskGetTickCount() + ticks) * 10000LL;
    if (transfer->bEndpointAddress == 1) {
        transfer->actual_num_bytes = transfer->num_bytes - (fault == SHORT && writes == 2);
        if (transfer->num_bytes == 3 && !memcmp(transfer->data_buffer, "~HS", 3))
            status_out = now = wake - 1;
        else last_out = ++now;
    } else {
        if (fault == GONE) {
            event(&(usb_host_client_event_msg_t){.event=USB_HOST_CLIENT_EVENT_DEV_GONE, .dev_gone.dev_hdl=device}, NULL);
            return ESP_OK;
        }
        if (fault == SERVICE && reads > 1) { now = wake; return -1; }
        if (!next->bytes || status_out + next->offset > wake) {
            now = wake;
            assert(now - status_out < 3100000);
            return ESP_ERR_TIMEOUT;
        }
        now = status_out + next->offset;
        transfer->status = fault == FAIL && reads > 1;
        transfer->actual_num_bytes = strlen(next->bytes);
        assert(transfer->actual_num_bytes <= transfer->num_bytes);
        memcpy(transfer->data_buffer, next->bytes, transfer->actual_num_bytes);
        ++next;
    }
    transfer->callback(transfer);
    if ((!fault || fault == FAIL) && now == status_out + 2999999) now += 2;  // Handler returns after expiry.
    return ESP_OK;
}

#define CHECK(x) do { if (!(x)) { ++errors; fprintf(stderr, "%d fault=%d: %s: %s\n", __LINE__, fault, #x, logline); } } while (0)
static void run(int usb_error, const Packet *packets) {
    usb_transfer_t t = {0};
    transfer = &t;
    now = 5000000000;
    saved = busy = gone = false;
    reads = writes = halts = flushes = warnings = 0;
    fault = usb_error;
    sent = logged = waits = disables = releases = 0;
    pending = enabled = lit = false;
    end_start = first_out = stopped = markers_at_submit = markers_at_read = 0;
    result[0] = 0;
    next = packets;
    logline[0] = 0;
    Printer p = {.in=0x81, .in_mps=64, .out=1, .armed=true};
    bool pre = (error <= -3 && error >= -5) || (fail_at && fail_at <= 5);
    bool invalid = error || fail_disable;
    CHECK(button(&p, true, 0, JOB) == (pre || fault == FIRST ? NOT_SENT : UNKNOWN));
    CHECK(saved && strstr(result, JOB " request_us=5000000000 markers="));
    CHECK(strstr(result, invalid ? "markers=invalid" : "markers=complete"));
    if (pre) {
        CHECK(!writes && !reads && !logline[0]);
    } else {
        CHECK(markers_at_submit == 5 && first_out == 5001001150);
        CHECK(writes == (fault == FIRST ? 1 : fault == SHORT ? 2 : (int)((sizeof LABEL + 254) / 256) + 1));
        if (fault == FIRST || fault == SHORT) {
            CHECK(!reads && !logline[0] && end_start >= first_out);
        } else {
            char timing[128];
            snprintf(timing, sizeof timing, "request_us=5000000000 out_us=%lld status_out_us=%lld", last_out, status_out);
            CHECK(strstr(logline, timing));
            CHECK(markers_at_read == 5);
            CHECK(stopped > first_out && end_start == stopped);
        }
    }
    if (fail_disable) CHECK(disables == fail_disable && enabled && !releases);
    if (fail_at) CHECK(sent == fail_at + (fail_disable != 1) && logged == sent);
    else if (!pre) CHECK(sent == 11 && logged == 11 && !lit);
    if (!fail_disable) CHECK(!pending && !enabled);
    if (halts || gone) {
        CHECK(busy);
        char before[512];
        strcpy(before, logline);
        now += 10000;
        t.callback(&t);
        CHECK(!busy && !strcmp(before, logline));
    }
    p.armed = true;
    int count = writes, pulses = sent;
    CHECK(button(&p, true, 0, JOB) == UNKNOWN && count == writes);
    CHECK(sent == pulses && saved);
}

#define HV "JOB[" JOB "]\r\n"
#define HS "\002x\003\r\n"
#define RUN(error, ...) run(error, (Packet[]){__VA_ARGS__, {0}})
static void marker_failures(void) {
    RUN(FIRST, {0});
    RUN(SHORT, {0});
    for (error = -3; error >= -7; --error) RUN(0, {0});
    for (error = -1; error >= -2; --error)
        for (fail_at = 1; fail_at <= 11; ++fail_at) {
            RUN(0, {1, HV HS HS HS});
            if (fail_at > 5) CHECK(strstr(logline, "frames=3 stop=window"));
        }
    error = -2;
    for (fail_disable = 1; fail_disable <= 2; ++fail_disable) {
        fail_at = 2;
        RUN(0, {0});
        fail_at = 6;
        RUN(GONE, {0});
        CHECK(strstr(logline, "stop=usb"));
    }
    error = fail_at = 0;
    fail_disable = 1;
    RUN(0, {1, HV HS HS HS});
}

int main(void) {
    RUN(0, {0});
    CHECK(strstr(logline, "match=0 hs_first_us=0 hs_end_us=0 frames=0 stop=window"));
    CHECK(stopped >= status_out + 3000000 && stopped < status_out + 3010000);
    CHECK(halts == 1 && flushes == 1 && !warnings && reads == 1);
    RUN(0, {100, "JOB["}, {202, JOB "]\r\n" HS}, {2999999, HS HS});
    CHECK(strstr(logline, "hv_first_us=5001020099 hv_end_us=5001020201 match=1 hs_first_us=5001020201 hs_end_us=5004019998 frames=3 stop=window"));
    RUN(0, {1, ""}, {20, "J"}, {30, ""}, {31, "OB[" JOB "]\r\n"});
    CHECK(strstr(logline, "match=1 hs_first_us=0 hs_end_us=0 frames=0 stop=window") && reads == 5);
    RUN(0, {1, ""}, {2999999, ""});
    CHECK(strstr(logline, "stop=window") && reads == 2);
    RUN(0, {1, HS}, {3000000, HV});
    CHECK(strstr(logline, "match=0") && strstr(logline, "frames=1 stop=window"));
    RUN(0, {1, "J"}, {3000001, "OB[" JOB "]\r\n"});
    CHECK(strstr(logline, "match=0") && strstr(logline, "stop=partial"));
    RUN(0, {1, "JOB[" JOB "]x\n"});
    CHECK(strstr(logline, "stop=malformed"));
    RUN(0, {1, "JOB[" JOB "\n"});
    CHECK(strstr(logline, "stop=malformed"));
    for (int f = REJECT; f <= FLUSH; ++f) {
        RUN(f, {1, HS}, {2999999, HV});
        CHECK(strstr(logline, "stop=usb"));
        if (f == HALT) CHECK(halts == 1 && flushes == 0);
    }
    marker_failures();
    return errors != 0;
}
