#include <stdio.h>
#include <string.h>
#include "station_observation.h"
#include "label.h"

static const char job[] = JOB;
#undef JOB
#undef LABEL
#undef ATTEMPT
#include "second.h"

enum { START = 23000000, END = START + 10000000 };
static int checks, failures;

#define EVENT(type, time) ((StationEvent){.kind = OBS_##type, .at_us = (time)})
#define HV(id, len) ((StationEvent){OBS_HV, START + 10, 0, (id), (len)})
#define STATUS(type, time, sent) ((StationEvent){OBS_HS_##type, (time), (sent), NULL, 0})
#define CHECK(name, assertion) do { \
    checks++; \
    if (!(assertion)) { \
        fprintf(stderr, "%s:%d: %s: %s\n", __FILE__, __LINE__, #name, #assertion); \
        failures++; \
    } \
} while (0)

static StationAction apply(StationObservation state, const StationEvent events[], size_t n) {
    StationAction result = OBS_WAIT;
    for (size_t i = 0; i < n; i++) result = station_observe(&state, events[i]);
    return result;
}

#define RUN(state, ...) apply(state, (StationEvent[]){__VA_ARGS__}, \
                              sizeof((StationEvent[]){__VA_ARGS__}) / sizeof(StationEvent))

int main(void) {
    char input[37] = JOB;
    StationObservation start = station_observation_start(input, 36, START);
    const StationEvent match = HV(JOB, 36);
    const StationEvent sent = EVENT(HS_SENT, START + 20);
    const StationEvent clean = STATUS(CLEAN, START + 30, START + 20);
    const StationEvent initial = STATUS(CLEAN, START + 1, 0);
    const StationEvent pending = STATUS(PENDING, START + 30, START + 20);
    const StationEvent later = EVENT(HS_SENT, START + 40);
    const StationEvent expired = EVENT(TICK, END);
    const StationEvent late = STATUS(CLEAN, END + 1, START + 20);

    input[35] = 'x';
    CHECK(copied_job, RUN(start, match) == OBS_QUERY_HS);
    CHECK(fresh_status, RUN(start, initial, match, sent, clean) == OBS_CANDIDATE);
    CHECK(initial_only, RUN(start, initial) == OBS_WAIT && RUN(start, initial, expired) == OBS_UNKNOWN);
    CHECK(no_query, RUN(start, match, clean) == OBS_UNKNOWN);
    CHECK(early_query, RUN(start, sent) == OBS_UNKNOWN);
    CHECK(delayed_initial, RUN(start, match, sent, STATUS(CLEAN, START + 30, 0)) == OBS_UNKNOWN);
    CHECK(wrong_job, RUN(start, HV(job, 36)) == OBS_UNKNOWN);
    CHECK(short_hv, RUN(start, HV(JOB, 35)) == OBS_UNKNOWN);
    CHECK(long_hv, RUN(start, HV(JOB "x", 37)) == OBS_UNKNOWN);
    CHECK(missing_hv_id, RUN(start, HV(NULL, 36)) == OBS_UNKNOWN);
    input[35] = JOB[35] == 'a' ? 'b' : 'a';
    CHECK(last_byte, RUN(start, HV(input, 36)) == OBS_UNKNOWN);
    input[14] = '4';
    CHECK(wrong_version, RUN(station_observation_start(input, 36, START), HV(input, 36)) == OBS_UNKNOWN);
    CHECK(short_id, RUN(station_observation_start(JOB, 35, START), match) == OBS_UNKNOWN);
    CHECK(missing_id, RUN(station_observation_start(NULL, 36, START), match) == OBS_UNKNOWN);

    CHECK(query_sent, RUN(start, match, sent) == OBS_WAIT && RUN(start, match, sent, expired) == OBS_UNKNOWN);
    CHECK(pending_work, RUN(start, match, sent, pending) == OBS_QUERY_HS);
    CHECK(next_query, RUN(start, match, sent, pending, later, STATUS(CLEAN, START + 50, START + 40)) == OBS_CANDIDATE);
    CHECK(previous_query, RUN(start, match, sent, pending, later, STATUS(CLEAN, START + 50, START + 20)) == OBS_UNKNOWN);
    CHECK(printer_error, RUN(start, match, sent, STATUS(ERROR, START + 30, START + 20)) == OBS_UNKNOWN);
    CHECK(malformed, RUN(start, match, sent, EVENT(MALFORMED, START + 21)) == OBS_UNKNOWN);
    CHECK(disconnected, RUN(start, match, sent, EVENT(DISCONNECTED, START + 21), clean) == OBS_UNKNOWN);
    CHECK(duplicate_hv, RUN(start, match, match) == OBS_UNKNOWN);
    CHECK(duplicate_query, RUN(start, match, sent, EVENT(HS_SENT, START + 21)) == OBS_UNKNOWN);
    CHECK(duplicate_status, RUN(start, match, sent, clean, clean) == OBS_UNKNOWN);
    CHECK(stopped, RUN(start, HV(job, 36), match, sent, clean) == OBS_UNKNOWN);

    CHECK(negative_start, RUN(station_observation_start(JOB, 36, -1), EVENT(TICK, 1)) == OBS_UNKNOWN);
    CHECK(before_start, RUN(start, EVENT(TICK, START - 1)) == OBS_UNKNOWN);
    CHECK(clock_reversed, RUN(start, match, EVENT(TICK, START + 15), EVENT(HS_SENT, START + 14)) == OBS_UNKNOWN);
    CHECK(simultaneous_query, RUN(start, match, EVENT(HS_SENT, START + 10)) == OBS_UNKNOWN);
    CHECK(simultaneous_response, RUN(start, match, sent, STATUS(CLEAN, START + 20, START + 20)) == OBS_UNKNOWN);
    CHECK(before_deadline, RUN(start, match, sent, STATUS(CLEAN, END - 1, START + 20)) == OBS_CANDIDATE);
    CHECK(at_deadline, RUN(start, match, sent, STATUS(CLEAN, END, START + 20)) == OBS_UNKNOWN);
    CHECK(after_deadline, RUN(start, match, sent, late) == OBS_UNKNOWN);
    CHECK(no_response, RUN(start, EVENT(TICK, END - 1)) == OBS_WAIT && RUN(start, expired) == OBS_UNKNOWN);
    CHECK(late_after_timeout, RUN(start, match, sent, expired, late) == OBS_UNKNOWN);
    CHECK(requery_deadline, RUN(start, match, sent, pending, later, STATUS(CLEAN, END, START + 40)) == OBS_UNKNOWN);
    CHECK(late_hv, RUN(start, (StationEvent){OBS_HV, END, 0, JOB, 36}) == OBS_UNKNOWN);

    CHECK(duplicate_initial, RUN(start, initial, initial) == OBS_UNKNOWN);
    CHECK(stale_pending, RUN(start, match, sent, STATUS(PENDING, START + 30, 0)) == OBS_UNKNOWN);
    CHECK(hv_at_start, RUN(start, (StationEvent){OBS_HV, START, 0, JOB, 36}) == OBS_UNKNOWN);
    CHECK(unexpected_fields, RUN(start, match, sent, (StationEvent){OBS_HS_CLEAN, START + 30, START + 20, job, 36}) == OBS_UNKNOWN);
    CHECK(unknown_event, RUN(start, EVENT(TICK, START), (StationEvent){.kind = 99, .at_us = START + 1}) == OBS_UNKNOWN);
    CHECK(tick_between, RUN(start, match, sent, EVENT(TICK, START + 25), clean) == OBS_CANDIDATE);
    CHECK(unsent_again, RUN(start, match, sent, pending, clean) == OBS_UNKNOWN);
    CHECK(late_without_requery, RUN(start, match, sent, pending, STATUS(CLEAN, START + 50, sent.at_us)) == OBS_UNKNOWN);
    CHECK(hv_as_query, RUN(start, match, STATUS(CLEAN, START + 30, match.at_us)) == OBS_UNKNOWN);
    CHECK(pending_as_query, RUN(start, match, sent, pending, STATUS(CLEAN, START + 50, pending.at_us)) == OBS_UNKNOWN);
    CHECK(early_error, RUN(start, STATUS(ERROR, START + 1, 0), match, sent, clean) == OBS_UNKNOWN);
    CHECK(late_query, RUN(start, match, EVENT(HS_SENT, END)) == OBS_UNKNOWN);
    CHECK(late_pending, RUN(start, match, sent, STATUS(PENDING, END, START + 20)) == OBS_UNKNOWN);

    StationEvent tagged = match;
    tagged.query_us = START + 1;
    CHECK(tagged_hv, RUN(start, tagged) == OBS_UNKNOWN);
    tagged = sent;
    tagged.query_us = START + 1;
    CHECK(tagged_send, RUN(start, match, tagged, clean) == OBS_UNKNOWN);
    tagged = EVENT(TICK, START + 12);
    tagged.query_us = START + 1;
    CHECK(tagged_tick, RUN(start, match, tagged, sent, clean) == OBS_UNKNOWN);
    CHECK(repeated_initial, RUN(start, initial, STATUS(CLEAN, START + 2, 0)) == OBS_UNKNOWN);
    CHECK(disconnect_now, RUN(start, EVENT(DISCONNECTED, START + 1)) == OBS_UNKNOWN);

    tagged = clean;
    tagged.length = 36;
    CHECK(unexpected_length, RUN(start, match, sent, tagged) == OBS_UNKNOWN);
    CHECK(stray_status, RUN(start, clean) == OBS_UNKNOWN);

    const StationEvent waiting = STATUS(PENDING, START + 1, 0);
    CHECK(initial_pending, RUN(start, waiting, match) == OBS_QUERY_HS && RUN(start, waiting, match, sent, clean) == OBS_CANDIDATE);
    CHECK(initial_pending_only, RUN(start, waiting) == OBS_WAIT && RUN(start, waiting, expired) == OBS_UNKNOWN);
    CHECK(initial_pending_requery, RUN(start, waiting, match, sent, pending, later, STATUS(CLEAN, START + 50, START + 40)) == OBS_CANDIDATE);
    CHECK(initial_pending_no_query, RUN(start, waiting, match, clean) == OBS_UNKNOWN);
    CHECK(initial_pending_wrong_job, RUN(start, waiting, HV(job, 36)) == OBS_UNKNOWN);
    CHECK(repeated_pending, RUN(start, waiting, waiting) == OBS_UNKNOWN && RUN(start, waiting, STATUS(PENDING, START + 2, 0)) == OBS_UNKNOWN);
    CHECK(mixed_initial, RUN(start, initial, STATUS(PENDING, START + 2, 0)) == OBS_UNKNOWN && RUN(start, waiting, STATUS(CLEAN, START + 2, 0)) == OBS_UNKNOWN);
    CHECK(simultaneous_requery, RUN(start, match, sent, pending, EVENT(HS_SENT, START + 30)) == OBS_UNKNOWN);
    CHECK(initial_after_hv, RUN(start, match, STATUS(PENDING, START + 11, 0)) == OBS_UNKNOWN);

    printf("%d checks, %d failed\n", checks, failures);
    return failures != 0;
}
