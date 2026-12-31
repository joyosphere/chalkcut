#include "station_usb.h"
#include <string.h>
#ifdef ESP_PLATFORM
#include "esp_timer.h"
#endif

StationPort station_port;
static struct {
    int64_t deadline, completed, submitted, next_probe;
    StationEventKind reply;
    enum { IN_IDLE, IN_WAIT, IN_READY } input;
    bool sending, failed, answered, prior, buffered;
    uint32_t tag;
    StationReplyParser parser;
} io;

static StationCompletion cancel_out(void) {
    if (!io.failed) {
        io.failed = true;
        usb_transfer_t *t = station_port.out;
        if (usb_host_endpoint_halt(t->device_handle, t->bEndpointAddress) == ESP_OK)
            (void)usb_host_endpoint_flush(t->device_handle, t->bEndpointAddress);
    }
    return OUT_FAILED;
}

static int64_t usb_now(void) {
    int64_t us = esp_timer_get_time();
    if (io.sending && us >= io.deadline) cancel_out();
    return us;
}

static void completed(usb_transfer_t *t) {
    if (t == station_port.in) io.input = IN_READY;
    else {
        io.sending = false;
        io.completed = esp_timer_get_time();
    }
}

static bool submit_out(const char *bytes, size_t n, uint32_t tag, int64_t end) {
    if (usb_now() >= end || io.failed || station_port.gone || io.sending || !n || n > 256) return false;
    usb_transfer_t *t = station_port.out;
    if (!t || !station_port.in || t == station_port.in || n > t->data_buffer_size) return false;
    memcpy(t->data_buffer, bytes, n);
    t->num_bytes = n;
    t->callback = completed;
    if (esp_timer_get_time() >= end || usb_host_transfer_submit(t) != ESP_OK) return false;
    io.deadline = end;
    io.sending = true;
    io.prior |= io.input != IN_IDLE || (tag && !io.answered);
    io.buffered |= io.parser.used != 0;
    io.answered = false;
    io.tag = tag;
    return true;
}

static bool service(int64_t end) {
    int64_t remaining = end - esp_timer_get_time();
    if (remaining <= 0) return false;
    TickType_t ticks = remaining > portTICK_PERIOD_MS * 1000LL ? 1 : 0;
    esp_err_t err = usb_host_client_handle_events(station_port.client, ticks);
    return usb_now() < end && !station_port.gone && (err == ESP_OK || err == ESP_ERR_TIMEOUT);
}

static StationCompletion poll_out(int64_t end) {
    int64_t us = usb_now();
    if (io.failed) return OUT_FAILED;
    if (end > io.deadline) end = io.deadline;
    if (us >= end || station_port.gone || (io.sending && !service(end))) return cancel_out();
    if (io.sending) return OUT_WAIT;
    usb_transfer_t *t = station_port.out;
    if (t->status != USB_TRANSFER_STATUS_COMPLETED || t->actual_num_bytes != t->num_bytes) return cancel_out();
    return OUT_DONE;
}

static uint32_t source(uint32_t tag, int64_t completed_us, int64_t submitted_us, bool prior, bool buffered) {
    return !prior && !buffered && submitted_us > completed_us ? tag : 0;
}

static bool read_packet(int64_t end, StationPacket *packet) {
    if (usb_now() >= end || io.failed || station_port.gone || io.sending) return false;
    usb_transfer_t *t = station_port.in;
    *packet = (StationPacket){0};
    if (io.input == IN_IDLE) {
        t->callback = completed;
        io.submitted = esp_timer_get_time();
        if (io.submitted >= end || usb_host_transfer_submit(t) != ESP_OK) return false;
        io.input = IN_WAIT;
    }
    if (io.input == IN_WAIT && !service(end)) return false;
    if (io.input == IN_WAIT) return true;
    io.input = IN_IDLE;
    if (t->status != USB_TRANSFER_STATUS_COMPLETED ||
        t->actual_num_bytes < 0 || t->actual_num_bytes > t->num_bytes) return false;
    // Inspect the entire IN before the cycle can issue a query mid-packet.
    StationReply reply;
    for (int i = 0; i < t->actual_num_bytes; i++) {
        if (io.answered) io.buffered = true;
        if (station_reply_byte(&io.parser, t->data_buffer[i], station_usb.last + 1, &reply)) {
            io.reply = reply.event.kind;
            io.answered = io.reply != OBS_MALFORMED;
        }
    }
    *packet = (StationPacket){(const char *)t->data_buffer, t->actual_num_bytes,
        source(io.tag, io.completed, io.submitted, io.prior, io.buffered)};
    return true;
}

// Before the first claim, leave a silent IN pending across status probes.
// The client task services both callbacks between calls, even during setup.
bool station_usb_ready(void (*restart)(void)) {
    int64_t now = usb_now();
    if (io.sending) return false;
    if (now >= io.next_probe) {
        io.next_probe = now + 5000000;
        io.parser = (StationReplyParser){0};
        submit_out("~HS", 3, 0, INT64_MAX);
        return false;
    }
    usb_transfer_t *out = station_port.out;
    if (io.answered || io.input == IN_WAIT || out->status != USB_TRANSFER_STATUS_COMPLETED ||
        out->actual_num_bytes != 3) return false;
    StationPacket packet;
    if (!read_packet(INT64_MAX, &packet) || !io.answered || io.reply != OBS_HS_CLEAN) return false;
    if (io.prior || io.buffered) { restart(); return false; }
    return true;
}

StationDevice station_usb = {.now=usb_now, .submit=submit_out, .poll=poll_out, .receive=read_packet};
