#include "station_adapter.h"
#include "station_attempt.h"
#include "station_net.h"
#include <stdio.h>
#include <string.h>

#define ID "01a2b378-bb04-7072-91df-cfcf6d1aa32c"
#define BITS "001101100111110100001010011101101000"
#define HS(work) "\002030,0,0,0812,00" work ",0,0,0,000,0,0,0\003\r\n" \
    "\002000,0,0,0,0,2,0,0,00000000,1,000\003\r\n\0020000,0\003\r\n"
enum Mode { GOOD, STALE, SILENT, OFFLINE, DROP, STORE, DUPLICATE, REFUSE, PARTIAL, STUCK, INVALID, LATE, UNPROVEN, BROKEN };
static enum Mode mode;
static CycleBuffer buf;
static int claims, reports, checks, attempts, submissions, reads, queries, finishes, failures, tests;
static int64_t us;
static uint32_t tag;
static size_t sent;
static bool committed, ordered, entered, released, unknown;
#define CHECK(name, expr) do { tests++; if (!(expr)) { failures++; \
    fprintf(stderr, "%s:%d " #name ": " #expr "\n", __FILE__, __LINE__); } } while (0)

esp_err_t station_token_read(char out[65]) { memset(out, 'x', 65); return mode == GOOD ? ESP_OK : ESP_ERR_INVALID_ARG; }
bool station_net_ready(void) { return mode != OFFLINE && !(mode == DROP && claims); }
TrialResult station_claim(StationServer server, StationClaim *out) {
    claims++;
    out->length = snprintf(out->bytes, sizeof out->bytes,
        "{\"jobId\":\"" ID "\",\"markerBits\":\"" BITS "\",\"dictionaryVersion\":\"trial\"}");
    return server.port == 443 ? TRIAL_BODY : TRIAL_UNKNOWN;
}
TrialResult station_report(StationServer s, const char *id, size_t n) {
    reports++;
    return n == 36 && !strcmp(id, ID) && s.port == 443 ? TRIAL_RECORDED : TRIAL_UNKNOWN;
}
bool station_hold_check(StationHold *b, char id[37]) { checks++; id[0] = 0; return b->seen; }
bool station_hold_unidentified(StationHold *b) { return b->seen = true; }
bool station_hold_set(StationHold *b, const char *id, size_t n) {
    return committed = b->seen = mode != STORE && n == 36 && !strcmp(id, ID);
}
esp_err_t station_attempt_claim(const char *id, size_t n) {
    attempts++;
    ordered = committed && n == 36 && !strcmp(id, ID);
    return mode == DUPLICATE ? ESP_ERR_INVALID_ARG : ESP_OK;
}
bool station_hold_finish(StationHold *b, const char *id, size_t n, StationAction action) {
    finishes++; unknown = action == OBS_UNKNOWN;
    released = b->seen && n == 36 && !strcmp(id, ID) && action == OBS_CANDIDATE;
    return released && mode != STUCK;
}
static int64_t now(void) { return us; }
static bool submit(const char *p, size_t n, uint32_t origin, int64_t end) {
    if (origin) {
        tag = origin;
        queries++;
        return end == 10000000 && n == 3 && !memcmp(p, "~HS", 3);
    }
    submissions++;
    ordered &= committed && attempts == 1 && p == buf.label + sent && n <= 256 && end == 3000000;
    if (mode == REFUSE || (mode == PARTIAL && sent)) return false;
    sent += n;
    return true;
}
static StationCompletion poll_out(int64_t end) {
    if (mode == LATE && sent == STATION_LABEL_SIZE) { us = end; return OUT_DONE; }
    if (mode == BROKEN) return OUT_FAILED;
    us += 50000;
    if (us > end || us > 4000000) return OUT_FAILED;
    return mode == SILENT && submissions == 2 ? OUT_WAIT : OUT_DONE;
}
static bool receive(int64_t end, StationPacket *in) {
    const char *bytes[] = {"JOB[" ID "]\r\n", HS("1"), HS("0"), &HS("0")[20], &HS("0")[50]};
    size_t sizes[] = {43, 82, 20, 30, 32};
    if (end != 10000000 || reads >= 5) return false;
    us++;
    *in = (StationPacket){bytes[reads], sizes[reads], mode == STALE && reads == 3 ? 1 : tag};
    if (mode == UNPROVEN) in->source = 0;
    reads++;
    return true;
}
static CycleResult run(enum Mode m) {
    mode = m;
    claims = reports = checks = attempts = submissions = reads = queries = finishes = 0;
    tag = sent = us = 0;
    committed = ordered = entered = released = unknown = false;
    StationDevice device = {.now=now, .submit=submit, .poll=poll_out, .receive=receive};
    StationMarker marker = {"trial", BITS};
    return station_adapter_cycle(&device, (StationServer){.port=443}, &marker, m != INVALID, &buf, &entered);
}
int main(void) {
    char token[65];
    memset(token, 'x', sizeof token);
    CHECK(wipe_success, station_adapter_token(token) && !memcmp(token, (char[65]){0}, 65));
    mode = DROP;
    memset(token, 'x', sizeof token);
    CHECK(wipe_failure, !station_adapter_token(token) && !memcmp(token, (char[65]){0}, 65));
    CycleResult r = run(GOOD);
    CHECK(commit_order, ordered && checks == 1 && claims == 1 && entered && sent == STATION_LABEL_SIZE);
    CHECK(confirmed_range, r.outcome == CYCLE_CANDIDATE && queries == 2 && tag == 2 && reads == 5);
    CHECK(finish_once, released && finishes == 1 && r.recorded && reports == 1);
    CHECK(stale_middle, run(STALE).outcome == CYCLE_UNKNOWN && reads == 5 && finishes == 1 && !released);
    r = run(SILENT);
    CHECK(whole_deadline, r.outcome == CYCLE_UNKNOWN && us == 3000000 && submissions == 2 && !reads);
    CHECK(timeout_hold, entered && finishes == 1 && unknown && r.recorded && reports == 1);
    CHECK(claim_offline, run(OFFLINE).outcome == CYCLE_CLAIM_UNKNOWN && !claims && !entered && !reports);
    r = run(DROP);
    CHECK(report_offline, r.outcome == CYCLE_CANDIDATE && !r.recorded && !reports && claims == 1);
    CHECK(no_commit, run(STORE).hold_failed && !attempts && !submissions && !finishes);
    CHECK(no_attempt, run(DUPLICATE).outcome == CYCLE_NOT_SENT && attempts == 1 && !entered && finishes == 1);
    CHECK(refused, run(REFUSE).outcome == CYCLE_NOT_SENT && entered && !sent && reports == 1);
    CHECK(partial, run(PARTIAL).outcome == CYCLE_UNKNOWN && sent == 256 && !reads && !released);
    CHECK(clear_failure, run(STUCK).hold_failed && finishes == 1 && released);
    CHECK(unidentified, run(INVALID).outcome == CYCLE_INVALID_JOB && !entered && !finishes);
    CHECK(late_callback, run(LATE).outcome == CYCLE_UNKNOWN && us == 3000000 && !reads);
    CHECK(unknown_source, run(UNPROVEN).outcome == CYCLE_UNKNOWN && queries == 1 && unknown);
    CHECK(failed_callback, run(BROKEN).outcome == CYCLE_UNKNOWN && submissions == 1 && !reads);
    printf("%d checks, %d failed\n", tests, failures);
    return failures != 0;
}
