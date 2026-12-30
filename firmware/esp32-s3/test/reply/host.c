#include "station_reply.h"
#include <stdio.h>
#include <string.h>

// Synthetic ~HS strings built from the ZPL Programming Guide, pp. 233–236.
#define FIRST "\002030,0,0,0812,000,0,0,0,000,0,0,0\003\r\n"
#define SECOND "\002000,0,0,0,0,2,0,0,00000000,1,000\003\r\n"
#define THIRD "\0020000,0\003\r\n"
#define HS FIRST SECOND THIRD
#define ID72 "01a2b378-bb03-7ec1-9a89-9f9915c63bda"
#define ID76 "01a2b378-bb04-7072-91df-cfcf6d1aa32c"
#define HV(id) "JOB[" id "]\r\n"

static int tests, failures;
#define CHECK(name, expr) do { ++tests; if (!(expr)) { ++failures; \
    fprintf(stderr, "host.c:%d %s: %s\n", __LINE__, #name, #expr); } } while (0)

static bool single(const char *input, size_t length, StationEventKind kind) {
    StationReplyParser parser = {0};
    StationReply reply;
    int count = 0;
    for (size_t i = 0; i <= length; ++i) {
        bool got = i == length ? station_reply_end(&parser, &reply)
                               : station_reply_byte(&parser, input[i], 7, &reply);
        if (!got) continue;
        StationEvent e = reply.event;
        if (++count > 1 || e.kind != kind || reply.first != 7 || reply.last != 7) return false;
        if (kind != OBS_MALFORMED && i != length - 1) return false;
        if (kind == OBS_HV && (!e.id || e.length != length - 7 ||
            memcmp(e.id, input + 4, e.length))) return false;
        if (kind != OBS_HV && (e.id || e.length)) return false;
    }
    return count == 1;
}
#define ONE(bytes, kind) single(bytes, sizeof(bytes) - 1, kind)
#define BAD(bytes) ONE(bytes, OBS_MALFORMED)

static bool change(size_t pos, const char *value, StationEventKind kind) {
    char hs[] = HS;
    if (*value) memcpy(hs + pos, value, strlen(value));
    else memmove(hs + pos, hs + pos + 1, sizeof hs - pos - 1);
    return single(hs, strlen(hs), kind);
}

static uint32_t transfer(size_t i, size_t cut, size_t length) {
    if (length == 125 && i >= 82) return 3; // T17: 64 + 18 + 43.
    return cut ? 1 + (i >= cut) : i + 1;
}

static bool stream(const char *bytes, size_t cut, size_t length) {
    StationReplyParser parser = {0};
    StationReply reply;
    size_t start = 0;
    for (size_t i = 0; i < length; ++i) {
        uint32_t index = transfer(i, cut, length);
        if (!station_reply_byte(&parser, bytes[i], index, &reply)) continue;
        bool hv = start == 82;
        if (i != start + (hv ? 42 : 81) || reply.first != transfer(start, cut, length) ||
            reply.last != index || reply.event.kind != (hv ? OBS_HV : OBS_HS_CLEAN)) return false;
        if (hv && (reply.event.length != 36 || !reply.event.id ||
            memcmp(reply.event.id, bytes + start + 4, 36))) return false;
        start = i + 1;
    }
    return start == length && !station_reply_end(&parser, &reply);
}

int main(void) {
    CHECK(job_id, ONE(HV(ID72), OBS_HV));
    CHECK(exact_bytes, ONE(HV("a\0\377b"), OBS_HV));
    CHECK(clean, ONE(HS, OBS_HS_CLEAN));
    CHECK(paper_out, change(5, "1", OBS_HS_ERROR));
    CHECK(pause, change(7, "1", OBS_HS_ERROR));
    CHECK(full, change(18, "1", OBS_HS_ERROR));
    CHECK(diagnostic, change(20, "1", OBS_HS_ERROR));
    CHECK(corrupt_ram, change(28, "1", OBS_HS_ERROR));
    CHECK(under_temp, change(30, "1", OBS_HS_ERROR));
    CHECK(over_temp, change(32, "1", OBS_HS_ERROR));
    CHECK(diagnostic_bit, change(37, "032", OBS_HS_ERROR));
    CHECK(head_up, change(43, "1", OBS_HS_ERROR));
    CHECK(ribbon_out, change(45, "1", OBS_HS_ERROR));
    CHECK(buffered, change(14, "100", OBS_HS_PENDING));
    CHECK(partial, change(22, "1", OBS_HS_PENDING));
    CHECK(waiting, change(53, "1", OBS_HS_PENDING));
    CHECK(remaining, change(55, "00000001", OBS_HS_PENDING));
    CHECK(error_first, change(16, "1,1", OBS_HS_ERROR));
    CHECK(mixed_bits, change(37, "097", OBS_HS_ERROR));
    CHECK(settings, change(37, "193", OBS_HS_CLEAN));
    CHECK(kiosk, change(49, "K", OBS_HS_CLEAN));
    CHECK(cut_stream, change(49, "S", OBS_HS_CLEAN));
    CHECK(mode_a, change(49, "A", OBS_HS_CLEAN));
    CHECK(bad_mode, change(49, "X", OBS_MALFORMED));
    CHECK(bad_flag, change(7, "2", OBS_MALFORMED));
    CHECK(bad_settings, change(37, "256", OBS_MALFORMED));
    CHECK(reserved, change(26, "1", OBS_MALFORMED));
    CHECK(constant, change(64, "0", OBS_MALFORMED));
    CHECK(field_count, change(4, "0", OBS_MALFORMED));
    CHECK(width, change(14, "", OBS_MALFORMED));
    CHECK(non_digit, change(76, "x", OBS_MALFORMED));
    CHECK(no_stx, change(0, "", OBS_MALFORMED));
    CHECK(no_etx, change(33, "", OBS_MALFORMED));
    CHECK(no_cr, change(70, "", OBS_MALFORMED));
    CHECK(no_lf, change(81, "", OBS_MALFORMED));
    CHECK(wrong_order, BAD(SECOND FIRST THIRD));
    CHECK(interrupted, BAD(FIRST HS));
    CHECK(nested_id, BAD(FIRST HV(ID72) SECOND THIRD));
    CHECK(truncated, BAD(FIRST SECOND));
    CHECK(usb_fake, BAD("\002x\003\r\n\002x\003\r\n\002x\003\r\n"));
    CHECK(host_fake, BAD("\0020,0\003\r\n\0021,2\003\r\n\0020,1\003\r\n"));
    CHECK(junk, BAD("!" HS));
    CHECK(prefix, BAD("JOX[x]\r\n"));
    CHECK(no_open, BAD("JOBx]\r\n"));
    CHECK(no_close, BAD("JOB[x\r\n"));
    CHECK(no_job_cr, BAD("JOB[x]\n"));
    CHECK(no_job_lf, BAD("JOB[x]\r"));
    CHECK(long_id, BAD(HV(ID76 "x")));
    CHECK(nested_job, BAD("JOB[x" HV("y")));
    CHECK(job_interrupted, BAD("JOB[x" HS));
    CHECK(empty_id, BAD(HV("")));
    CHECK(double_close, BAD("JOB[x]]\r\n"));
    CHECK(unused_digit, change(41, "x", OBS_MALFORMED));
    CHECK(bad_sram, change(78, "2", OBS_MALFORMED));
    CHECK(bad_thermal, change(47, "2", OBS_MALFORMED));
    CHECK(t17_72, stream(HS HV(ID72), 64, 125));
    CHECK(t17_76, stream(HS HV(ID76), 64, 125));
    const char sequence[] = HS HV(ID76) HS;
    CHECK(before_query, stream(sequence, 126, 207));
    CHECK(after_query, stream(sequence, 125, 207));
    CHECK(bytewise, stream(sequence, 0, 207));
    CHECK(whole, stream(sequence, 207, 207));
    for (size_t cut = 1; cut < sizeof sequence - 1; ++cut)
        CHECK(every_cut, stream(sequence, cut, 207));
    StationReplyParser parser = {0};
    StationReply reply;
    bool early = station_reply_byte(&parser, 2, 8, &reply) ||
                 station_reply_byte(&parser, '0', 9, &reply);
    CHECK(end_range, !early && station_reply_end(&parser, &reply) &&
          reply.first == 8 && reply.last == 9 && reply.event.kind == OBS_MALFORMED);
    printf("%d tests, %d failures\n", tests, failures);
    return failures != 0;
}
