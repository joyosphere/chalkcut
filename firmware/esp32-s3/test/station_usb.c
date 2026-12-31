#define main legacy_usb
#include "usb.c"
#undef main
#define portTICK_PERIOD_MS 10
#define usb_host_transfer_submit(t) (transfer = (t), usb_host_transfer_submit(t))
static int events(int c, TickType_t ticks) {
    assert(ticks <= 1);
    if (fault == SHORT || fault == FAIL) {
        transfer->status = fault == FAIL;
        transfer->actual_num_bytes = transfer->num_bytes - (fault == SHORT);
        transfer->callback(transfer);
        return ESP_OK;
    }
    if (fault == SERVICE) return -1;
    if (!ticks) return ESP_ERR_TIMEOUT;
    return usb_host_client_handle_events(c, ticks);
}
#define usb_host_client_handle_events events
#include <station_usb.c>

static usb_transfer_t outgoing, rx;
static int tests;
static int64_t end;
#define TEST(name, x) do { ++tests; if (!(x)) { ++errors; \
    fprintf(stderr, "%s:%d " #name ": " #x "\n", __FILE__, __LINE__); } } while (0)

static void boot(void) {
    memset(&io, 0, sizeof io);
    outgoing = (usb_transfer_t){.bEndpointAddress=1, .data_buffer_size=256};
    rx = (usb_transfer_t){.bEndpointAddress=0x81, .num_bytes=64};
    station_port = (StationPort){.in=&rx, .out=&outgoing};
    saved = true;
    fault = reads = writes = halts = flushes = 0;
    halted_ep = flushed_ep = 0;
    status_out = now = 5000000000;
    end = now + 3000000;
}

static void cancellation(int cause) {
    boot();
    char bytes[257] = {1};
    TEST(limit, !station_usb.submit(bytes, sizeof bytes, 0, end) && !writes);
    TEST(copy, station_usb.submit(bytes, 256, 0, end) && writes == 1 && outgoing.num_bytes == 256);
    bytes[0] = 2;
    TEST(busy_out, !station_usb.submit(bytes, 1, 0, end) && writes == 1);
    fault = cause;
    if (cause == GONE) {
        station_port.gone = true;
        TEST(lost_after_submit, station_usb.poll(end) == OUT_FAILED && halts == 1 && flushes == 1);
    } else if (cause == FAIL) {
        TEST(bad_status, station_usb.poll(end) == OUT_FAILED && halts == 1 && flushes == 1);
    } else if (cause) {
        TEST(failure, station_usb.poll(end) == OUT_FAILED && halts == 1 && flushes == 1);
    } else {
        now = end - 1;
        TEST(wait, station_usb.poll(end) == OUT_WAIT && !halts);
        now++;
        TEST(expiry, station_usb.now() == end && halts == 1 && flushes == 1);
    }
    TEST(out_endpoint, halted_ep == 1 && flushed_ep == 1);
    TEST(no_retry, !station_usb.submit(bytes, 1, 0, end+100) && writes == 1);
    TEST(retained, outgoing.callback && outgoing.data_buffer[0] == 1 && outgoing.num_bytes == 256);
    if (outgoing.callback && cause != SHORT && cause != FAIL) outgoing.callback(&outgoing);
    TEST(once, station_usb.poll(end) == OUT_FAILED && halts == 1 && flushes == 1);
    TEST(stopped, !station_usb.submit(bytes, 1, 0, end+100) && writes == 1);
}

static void exchange(bool extra) {
    boot();
    StationPacket p = {0};
    next = (Packet[]){{10001, extra ? HV "J" : HV}, {100, "\002"}, {0}};
    TEST(print, station_usb.submit("x", 1, 0, end) && station_usb.poll(end) == OUT_DONE);
    TEST(idle, station_usb.receive(end, &p) && !p.bytes && !p.size && reads == 1);
    TEST(job, station_usb.receive(end, &p) && p.bytes && !p.source && reads == 1);
    TEST(query, station_usb.submit("~HS", 3, 1, end) && station_usb.poll(end) == OUT_DONE);
    TEST(stable, p.bytes && !memcmp(p.bytes, HV, sizeof HV - 1));
    now++;
    TEST(response, station_usb.receive(end, &p) && p.size == 1 && p.source == (extra ? 0u : 1u));
    TEST(queued, station_usb.receive(end, &p) && !p.bytes);
    TEST(again, station_usb.submit("~HS", 3, 2, end));
    rx.actual_num_bytes = 1;
    rx.data_buffer[0] = '0';
    if (rx.callback) rx.callback(&rx);
    TEST(query_done, station_usb.poll(end) == OUT_DONE);
    now++;
    next = (Packet[]){{100, "0"}};
    TEST(old_reply, station_usb.receive(end, &p) && p.size == 1 && p.source == 0 && reads == 3);
}

enum Origin { UNANSWERED, EARLY_IN, SAME_TIME };
static void origin(enum Origin scenario) {
    boot();
    StationPacket p = {0};
    next = (Packet[]){{100, HV}, {0}};
    TEST(sent, station_usb.submit("x", 1, 0, end) && station_usb.poll(end) == OUT_DONE);
    TEST(clean_start, station_usb.receive(end, &p) && p.size == sizeof HV - 1 && !io.parser.used);
    int64_t started = now;
    if (scenario == EARLY_IN) TEST(before_query, station_usb.receive(end, &p) && !p.bytes);
    TEST(first_query, station_usb.submit("~HS", 3, 1, end) && station_usb.poll(end) == OUT_DONE);
    if (scenario == UNANSWERED) {
        TEST(second_query, station_usb.submit("~HS", 3, 2, end) && station_usb.poll(end) == OUT_DONE);
        now++;
    }
    TEST(empty_parser, !io.parser.used && !io.buffered);
    if (scenario == EARLY_IN) {
        now++;
        rx.data_buffer[0] = 2;
        rx.actual_num_bytes = 1;
        rx.callback(&rx);
        TEST(early_in, station_usb.receive(end, &p) && p.size == 1 && !p.source && io.submitted == started);
    } else {
        next = (Packet[]){{100, "\002"}, {0}};
        if (scenario == SAME_TIME) TEST(same_tick, station_usb.receive(end, &p) && !p.bytes);
        if (scenario == SAME_TIME) TEST(same_time, station_usb.receive(end, &p) && p.size == 1 && !p.source);
        else TEST(unanswered, station_usb.receive(end, &p) && p.size == 1 && !p.source);
    }
}

int main(void) {
    origin(UNANSWERED);
    origin(EARLY_IN);
    origin(SAME_TIME);
    cancellation(GONE);
    cancellation(FAIL);
    cancellation(0);
    cancellation(SERVICE);
    cancellation(SHORT);
    boot();
    outgoing.data_buffer_size = 1;
    TEST(capacity, !station_usb.submit("xx", 2, 0, end) && !writes);
    boot();
    TEST(late, !station_usb.submit("x", 1, 0, now) && !writes);
    TEST(exclusive, source(7, 9, 10, false, false) == 7);
    TEST(prequery, source(7, 9, 8, false, false) == 0);
    TEST(simultaneous, source(7, 9, 9, false, false) == 0);
    TEST(outstanding, source(7, 9, 10, true, false) == 0);
    TEST(buffered, source(7, 9, 10, false, true) == 0);
    fault = FIRST;
    TEST(refused, !station_usb.submit("x", 1, 0, end) && writes == 1);
    boot();
    station_port.gone = true;
    StationPacket p;
    TEST(detached, !station_usb.submit("x", 1, 0, end) && !station_usb.receive(end, &p) && !writes && !reads);
    for (int i = 0; i < 3; i++) {
        boot();
        TEST(pending, station_usb.submit("x", 1, 0, end));
        now = end;
        if (!i) TEST(poll_expired, station_usb.poll(end) == OUT_FAILED);
        if (i == 1) TEST(submit_expired, !station_usb.submit("y", 1, 0, end+1));
        if (i == 2) TEST(read_expired, !station_usb.receive(end+1, &p));
        TEST(cancel_first, halts == 1 && flushes == 1 && !reads && writes == 1);
    }
    boot();
    fault = HALT;
    TEST(halt_error, station_usb.submit("x", 1, 0, end));
    now = end;
    TEST(no_flush, station_usb.now() == end && halts == 1 && flushes == 0);
    exchange(false);
    exchange(true);
    printf("%d tests, %d failed\n", tests, errors);
    return errors != 0;
}
