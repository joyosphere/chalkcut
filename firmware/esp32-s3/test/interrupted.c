#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "trial.h"

typedef int esp_err_t, usb_host_client_handle_t, usb_device_handle_t;
typedef uint32_t TickType_t;
enum { ESP_OK, ESP_ERR_TIMEOUT, USB_HOST_CLIENT_EVENT_NEW_DEV, USB_HOST_CLIENT_EVENT_DEV_GONE };
enum { USB_TRANSFER_STATUS_COMPLETED, OUTS = (sizeof LABEL + 254) / 256 + 1 };
typedef struct {
    int event;
    struct { int address; } new_dev;
    struct { int dev_hdl; } dev_gone;
} usb_host_client_event_msg_t;
typedef struct usb_transfer {
    int device_handle, bEndpointAddress, num_bytes, status, actual_num_bytes;
    uint8_t data_buffer[256];
    void (*callback)(struct usb_transfer *);
} usb_transfer_t;

static enum { TIMEOUT, HALT_ERROR, DISCONNECT, FULL_PACKET } fault;
static int at, submits, saves, halts, flushes, warnings, errors, mps;
static TickType_t tick, start;
static char evidence[512];
#define pdMS_TO_TICKS(ms) ((ms) / 10)
#define xTaskGetTickCount() tick
#define ESP_LOGI(tag, fmt, ...) do { if (!strcmp(tag, "E2V")) { \
    size_t n = strlen(evidence); \
    snprintf(evidence + n, sizeof evidence - n, fmt "\n", __VA_ARGS__); \
} } while (0)
#define ESP_LOGW(tag, msg) do { assert(!strcmp(msg, "USB timeout")); ++warnings; } while (0)
#define CHECK(x) do { if (!(x)) { ++errors; fprintf(stderr, "%d at=%d fault=%d mps=%d: %s: %s\n", \
    __LINE__, at, fault, mps, #x, evidence); } } while (0)

int nvs_get_str(int s, const char *k, char *v, size_t *n) {
    assert(!s && !strcmp(k, ATTEMPT) && !v && n);
    return saves ? ESP_OK : ESP_ERR_NVS_NOT_FOUND;
}
int nvs_set_str(int s, const char *k, const char *v) {
    assert(!s && !strcmp(k, ATTEMPT) && !strcmp(v, JOB) && !submits);
    return ESP_OK;
}
int nvs_commit(int s) { assert(!submits); ++saves; return s; }
#ifdef JOB_RESPONSE
int64_t esp_timer_get_time(void) { return tick * 10000LL; }
bool video_begin(void) { return true; }
bool video_end(void) { return true; }
#endif
int usb_host_transfer_submit(usb_transfer_t *);
int usb_host_client_handle_events(int, TickType_t);
#define usb_host_endpoint_halt(d, ep) (assert((ep) == transfer->bEndpointAddress), ++halts, fault == HALT_ERROR)
#define usb_host_endpoint_flush(d, ep) (assert(halts == 1 && (ep) == transfer->bEndpointAddress), ++flushes, ESP_OK)
#include "../main/main.c"

int usb_host_transfer_submit(usb_transfer_t *t) {
    assert(!busy && saves == 1 && ++submits <= OUTS + 2);
    assert(t->bEndpointAddress == (submits <= OUTS ? 1 : 0x81));
    if (submits == at) start = tick;
    return ESP_OK;
}

int usb_host_client_handle_events(int c, TickType_t ticks) {
    assert(c == client && busy && !gone && ticks && tick - start < 320);
    if (submits < at) {
        transfer->actual_num_bytes = transfer->num_bytes;
        transfer->callback(transfer);
        return ESP_OK;
    }
    if (fault == DISCONNECT) {
        event(&(usb_host_client_event_msg_t){.event=USB_HOST_CLIENT_EVENT_DEV_GONE, .dev_gone.dev_hdl=device}, NULL);
        return ESP_OK;
    }
    if (fault == FULL_PACKET && tick == start && submits == at) {
        // One full packet, then silence. A larger IN stays pending without a short packet.
        assert(transfer->num_bytes >= mps && transfer->num_bytes % mps == 0);
        memset(transfer->data_buffer, 'x', mps);
        transfer->data_buffer[0] = 2;
        if (transfer->num_bytes == mps) {
            transfer->actual_num_bytes = mps;
            transfer->callback(transfer);
            return ESP_OK;
        }
    }
    tick += ticks;
    return ESP_ERR_TIMEOUT;
}

static bool select_in(Printer *p, int size) {
    uint8_t cfg[] = {9,4,0,0,2,7,1,2,0, 7,5,1,2,64,0,0, 7,5,0x81,2,size,size >> 8,0};
    return select_printer(p, cfg, sizeof cfg);
}

static void interrupt_transfer(void) {
    usb_transfer_t t = {0};
    transfer = &t;
    busy = gone = false;
    saves = submits = halts = flushes = warnings = 0;
    tick = start = 100;
    evidence[0] = 0;
    Printer p;
    assert(select_in(&p, mps));
    p.armed = true;
    CHECK(button(&p, true, 0, JOB) == UNKNOWN);
    CHECK(saves == 1 && busy);
    if (fault == DISCONNECT) {
        CHECK(gone && !halts && !flushes && !warnings && tick == start);
    } else {
        CHECK(tick - start == 300 && halts == 1);
        CHECK(flushes == (fault != HALT_ERROR));
#ifdef JOB_RESPONSE
        CHECK(warnings == (at <= OUTS));
#else
        CHECK(warnings == 1);
#endif
    }
    if (fault == FULL_PACKET) {
        CHECK(strstr(evidence, "hs_first_us=1000000 hs_end_us=0 frames=0 stop=partial"));
        CHECK(submits == at + 1);
    } else CHECK(submits == at);
#ifdef JOB_RESPONSE
    if (at < OUTS) CHECK(!evidence[0]);
    if (at == OUTS) {
        CHECK(strstr(evidence, "out_us=1000000 status_out_us=0\n"));
        CHECK(strstr(evidence, "frames=0 stop=usb"));
    }
    if (at > OUTS && fault != FULL_PACKET)
        CHECK(strstr(evidence, fault == TIMEOUT ? "stop=window" : "stop=usb"));
#endif
    int count = submits;
    char before[sizeof evidence];
    strcpy(before, evidence);
    // Even a late success cannot complete or restart the trial.
    t.actual_num_bytes = fault == HALT_ERROR ? t.num_bytes : 0;
    t.status = fault == HALT_ERROR ? USB_TRANSFER_STATUS_COMPLETED : 1;
    t.callback(&t);
    CHECK(!busy && !strcmp(before, evidence));
    assert(select_in(&p, mps));
    p.armed = true;
    CHECK(button(&p, true, 0, JOB) == UNKNOWN && saves == 1 && submits == count);
}

int main(void) {
    mps = 64;
    for (at = 1; at <= OUTS + 1; ++at)
        for (fault = TIMEOUT; fault <= DISCONNECT; ++fault) interrupt_transfer();
#ifdef JOB_RESPONSE
    at = OUTS + 1;
    fault = FULL_PACKET;
    for (mps = 64; mps >= 8; mps /= 2) interrupt_transfer();
#endif
    Printer p;
    CHECK(!select_in(&p, 0));
    CHECK(!select_in(&p, 48));
    CHECK(!select_in(&p, 320));
    return errors != 0;
}
