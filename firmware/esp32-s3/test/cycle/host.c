#include "station_cycle.h"
#include "station_attempt.h"
#include "station_reply.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define ID "01a2b378-bb04-7072-91df-cfcf6d1aa32c"
#define BITS "001101100111110100001010011101101000"
#define BODY(id,bits) "{\"jobId\":\"" id "\",\"markerBits\":\"" bits "\",\"dictionaryVersion\":\"trial\"}"
#define HV "JOB[" ID "]\r\n"
#define FIRST(e,w) "\002030," e ",0,0812,00" w ",0,0,0,000,0,0,0\003\r\n"
#define REST "\002000,0,0,0,0,2,0,0,00000000,1,000\003\r\n\0020000,0\003\r\n"
#define CLEAN FIRST("0","0") REST
enum { START = 200, END = START + 10000000 };
typedef struct {
    bool held, empty, lost, storage, refused, uncertain, slow, query_error, ambiguous, offline, stuck, delayed;
    esp_err_t attempt;
    const char *body, *input[5];
    int64_t last_at;
    unsigned first;
} Scenario;
static Scenario s;
static int tests, failures, n, reads, claims, sends, reports;
static int64_t time_us, times[64], query_us;
static char logbook[65];
static CycleBuffer buf;
// h held, c claim, ? unidentified, + hold, a attempt, t time, s send, b begin,
// r read, q query, p proof, e end (x truncated), - clear, R report, ! bad argument.
static void mark(char op) {
    assert(n < 64);
    logbook[n] = op;
    times[n++] = time_us;
    logbook[n] = 0;
}
static bool held(void *p) { mark('h'); return ((Scenario *)p)->held; }
static bool unidentified(void *p) { mark('?'); return ((Scenario *)p)->held = !s.storage; }
static bool hold(void *p, const char *id) { mark(strcmp(id, ID) ? '!' : '+'); return ((Scenario *)p)->held = !s.storage; }
static bool clear(void *p, const char *id) {
    mark(s.held && !strcmp(id, ID) ? '-' : '!'); ((Scenario *)p)->held = s.stuck; return !s.stuck;
}
static TrialResult claim(StationServer server, StationClaim *out) {
    mark(server.port == 443 ? 'c' : '!'); claims++;
    if (s.empty || s.lost) return s.empty ? TRIAL_EMPTY : TRIAL_UNKNOWN;
    const char *body = s.body ? s.body : BODY(ID,BITS);
    memcpy(out->bytes, body, out->length = strlen(body));
    return TRIAL_BODY;
}
static TrialResult report(StationServer server, const char *id, size_t len) {
    mark(server.port == 443 && len == 36 && !strcmp(id, ID) ? 'R' : '!');
    reports++; time_us += 5000000;
    return s.offline ? TRIAL_UNKNOWN : TRIAL_RECORDED;
}
esp_err_t station_attempt_claim(const char *id, size_t len) {
    mark(s.held && len == 36 && !strcmp(id, ID) ? 'a' : '!'); time_us = START; return s.attempt;
}
static StationTransfer send_label(void *p, const StationPayload *v) {
    mark(p == &s && s.held && v->bytes == buf.label && v->size == 4635 && !strcmp(v->id, ID) ? 's' : '!');
    sends++; time_us = s.slow ? END : START + 10;
    return s.refused ? REJECTED_BEFORE_SEND : s.uncertain ? TRANSFER_UNCERTAIN : TRANSFER_ACCEPTED;
}
static int64_t now(void *p) { mark(p == &s ? 't' : '!'); return time_us; }
static bool read_in(void *p, int64_t until, CycleInput *in) {
    mark(p == &s && until == END && time_us < END ? 'r' : '!');
    assert(reads < 4);
    const char *bytes = s.input[reads++];
    time_us = !bytes ? END : s.last_at && !s.input[reads] ? s.last_at : time_us + 10;
    *in = (CycleInput){bytes, bytes ? strlen(bytes) : 0, reads};
    return !bytes || strcmp(bytes, "disconnect");
}
static bool query(void *p, int64_t until) {
    mark(p == &s && until == END && time_us < END ? 'q' : '!'); query_us = ++time_us; return !s.query_error;
}
static bool proven(void *p, uint32_t first, uint32_t last, int64_t when) {
    mark(p == &s && first == (s.first ? s.first : last) && last == (unsigned)reads && when == query_us ? 'p' : '!');
    if (s.delayed) time_us = END;
    return !s.ambiguous;
}
StationObservation begin(const char *id, size_t len, int64_t start) {
    mark(start == START ? 'b' : '!'); return station_observation_start(id, len, start);
}
bool finish(StationReplyParser *parser, StationReply *reply) {
    bool cut = station_reply_end(parser, reply); mark(cut ? 'x' : 'e'); return cut;
}
static const CycleIO io = {&s, {.port=443}, claim, report, held, unidentified, hold, clear,
                           send_label, now, read_in, query, proven};
static const StationMarker markers[] = {{"trial", BITS}, {"trial", "1111"}};
static void check(int line, const char *name, CycleOutcome want, const char *trace, int64_t at, Scenario test) {
    s = test;
    n = reads = claims = sends = reports = time_us = query_us = 0;
    logbook[0] = 0;
    CycleResult r = station_cycle(&io, markers, 2, &buf);
    bool ok = claims <= 1 && sends <= 1 && reports <= 1 && (!strchr(logbook, '-') || r.outcome == CYCLE_CANDIDATE)
        && !strcmp(logbook, trace) && n && times[n-1] == at && r.outcome == want && r.hold_failed == (s.storage || s.stuck)
        && !strcmp(r.id, strchr(trace, '+') ? ID : "") && r.recorded == (reports && !s.offline);
    bool must_hold = test.held || (!test.storage && (strchr(trace, '?') || strchr(trace, '+')) &&
                                  (want != CYCLE_CANDIDATE || test.stuck));
    ok &= s.held == must_hold;
    if (s.held) {
        int before = n;
        CycleResult again = station_cycle(&io, markers, 2, &buf);
        ok &= again.outcome == CYCLE_HELD && s.held && !strcmp(logbook + before, "h")
            && claims <= 1 && sends <= 1 && reports <= 1;
    }
    tests++;
    if (!ok) {
        failures++;
        fprintf(stderr, "host.c:%d %s: expected %s at %lld, got %s\n", line, name, trace, (long long)at, logbook);
    }
}
#define CHECK(name,result,trace,at,...) check(__LINE__, #name, CYCLE_##result, trace, at, (Scenario){__VA_ARGS__})
#define SENT "hc+atsbt"
#define ASK SENT "rtqt"
#define CLEAN_END ASK "rtpte-R"
int main(void) {
    CHECK(already_held, HELD, "h", 0, .held=true);
    CHECK(empty, NO_JOB, "hc", 0, .empty=true);
    CHECK(claim_lost, CLAIM_UNKNOWN, "hc", 0, .lost=true);
    CHECK(wrong_version, INVALID_JOB, "hc?", 0, .body=BODY("01a2b378-bb04-4072-91df-cfcf6d1aa32c",BITS));
    CHECK(untrusted, INVALID_JOB, "hc?", 0, .body=BODY(ID,"0000"));
    CHECK(unidentified_failed, INVALID_JOB, "hc?", 0, .body="{}", .storage=true);
    CHECK(label_failed, INVALID_JOB, "hc+", 0, .body=BODY(ID,"1111"));
    CHECK(hold_failed, NOT_SENT, "hc+", 0, .storage=true);
    CHECK(blocked, NOT_SENT, "hc+a", 0, .attempt=ESP_ERR_INVALID_ARG);
    CHECK(no_attempt, UNKNOWN, "hc+a", 0, .attempt=ESP_ERR_INVALID_STATE);
    CHECK(refused, NOT_SENT, "hc+atsR", 210, .refused=true);
    CHECK(silence, UNKNOWN, SENT "rteR", END, .uncertain=true);
    CHECK(send_timeout, UNKNOWN, SENT "eR", END, .slow=true);
    CHECK(disconnect, UNKNOWN, SENT "rteR", 220, .input={"disconnect"});
    CHECK(malformed, UNKNOWN, SENT "rteR", 220, .input={"bad"});
    CHECK(wrong_job, UNKNOWN, SENT "rteR", 220, .input={"JOB[other]\r\n"});
    CHECK(initial_only, UNKNOWN, SENT "rtptrteR", END, .input={CLEAN});
    CHECK(query_failed, UNKNOWN, ASK "eR", 221, .input={HV}, .query_error=true);
    CHECK(printer_error, UNKNOWN, ASK "rtpteR", 231, .input={HV,FIRST("1","0") REST});
    CHECK(unproven, UNKNOWN, ASK "rtpteR", 231, .input={HV,CLEAN}, .ambiguous=true);
    CHECK(across_query, UNKNOWN, ASK "rtteR", 231, .input={HV FIRST("0","0"),REST});
    CHECK(truncated, UNKNOWN, ASK "rtrtxR", END, .input={HV,FIRST("0","0"),REST}, .last_at=END);
    CHECK(expired, UNKNOWN, ASK "rteR", END, .input={HV,CLEAN}, .last_at=END);
    CHECK(late, UNKNOWN, ASK "rteR", END+1, .input={HV,CLEAN}, .last_at=END+1);
    CHECK(before_expiry, CANDIDATE, CLEAN_END, END-1, .input={HV,CLEAN}, .last_at=END-1);
    CHECK(candidate, CANDIDATE, ASK "rtrtpte-R", 241, .input={HV,FIRST("0","0"),REST}, .first=2);
    CHECK(initial_then_match, CANDIDATE, SENT "rtptrtqtrtpte-R", 241, .input={CLEAN,HV,CLEAN});
    CHECK(pending, CANDIDATE, ASK "rtptqtrtpte-R", 242, .input={HV,FIRST("0","1") REST,CLEAN});
    CHECK(report_lost, CANDIDATE, CLEAN_END, 231, .input={HV,CLEAN}, .offline=true);
    CHECK(clear_failed, CANDIDATE, CLEAN_END, 231, .input={HV,CLEAN}, .stuck=true);
    CHECK(tick, CANDIDATE, SENT "rtrtqtrtpte-R", 241, .input={"",HV,CLEAN});
    CHECK(unknown_report_lost, UNKNOWN, SENT "rteR", END, .offline=true);
    CHECK(label_hold_failed, INVALID_JOB, "hc+", 0, .body=BODY(ID,"1111"), .storage=true);
    CHECK(proof_timeout, UNKNOWN, ASK "rtpteR", END, .input={HV,CLEAN}, .delayed=true);
    printf("%d tests, %d failures\n", tests, failures);
    return failures != 0;
}
