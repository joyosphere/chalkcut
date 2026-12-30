#include <stdio.h>
#include <string.h>
#include "station_job.h"
#include "label.h"

#define BODY(id, bits, version) "{\"jobId\":\"" id "\",\"markerBits\":\"" bits "\",\"dictionaryVersion\":\"" version "\"}"
#define SERVER BODY(JOB, "1111", "trial")
// Inner rows of the 76 mm trial label, black = 1. Neither fixture defines a dictionary.
#define SAMPLE "110010" "011000" "001011" "110101" "100010" "010111"
#define CLAIM(json) (StationClaim){.length = sizeof(json) - 1, .bytes = json}

static const StationMarker markers[] = {{"trial", "1111"}, {"sample-6x6", SAMPLE}};
static StationJob job;
static int tests, failures;
#define CHECK(name, ...) do { tests++; if (!(__VA_ARGS__)) { \
    fprintf(stderr, "%s:%d %s: %s\n", __FILE__, __LINE__, #name, #__VA_ARGS__); failures++; } } while (0)

static bool decode(TrialResult result, const StationClaim *claim) {
    return station_job_decode(result, claim, markers, 2, &job);
}

static bool rejected(StationClaim claim) {
    memset(&job, 'x', sizeof job);
    return !decode(TRIAL_BODY, &claim) && !job.id[0] && !job.marker_bits[0] && !job.dictionary_version[0];
}

int main(void) {
    StationClaim claim = CLAIM(SERVER);
    memset(claim.bytes + claim.length, '!', sizeof claim.bytes - claim.length);
    bool ok = decode(TRIAL_BODY, &claim);
    memset(&claim, 0, sizeof claim);
    CHECK(server_owned, ok && !strcmp(job.id, JOB) && !strcmp(job.marker_bits, "1111") &&
        !strcmp(job.dictionary_version, "trial"));

    char bits[] = SAMPLE, version[] = "sample-6x6";
    StationMarker list[] = {markers[0], {version, bits}};
    claim = CLAIM(BODY(JOB, SAMPLE, "sample-6x6"));
    ok = station_job_decode(TRIAL_BODY, &claim, list, 2, &job);
    bits[0] = version[0] = claim.bytes[0] = 0;
    CHECK(chalktag_rows, ok && !strcmp(job.marker_bits, SAMPLE) && !strcmp(job.dictionary_version, "sample-6x6"));
    claim = CLAIM(" { \"dictionaryVersion\" : \"trial\",\r\n\"jobId\":\"" JOB "\",\t\"markerBits\":\"1111\" }");
    CHECK(reordered, decode(TRIAL_BODY, &claim) && !strcmp(job.id, JOB) && !strcmp(job.marker_bits, "1111"));

    claim = CLAIM(SERVER);
    CHECK(only_body, !decode(TRIAL_UNKNOWN, &claim) && !decode(TRIAL_EMPTY, &claim) && !decode(TRIAL_RECORDED, &claim));
    CHECK(no_list, !station_job_decode(TRIAL_BODY, &claim, NULL, 1, &job));
    CHECK(empty_list, !station_job_decode(TRIAL_BODY, &claim, markers, 0, &job));
    CHECK(no_output, !station_job_decode(TRIAL_BODY, &claim, markers, 2, NULL));
    memset(&job, 'x', sizeof job);
    CHECK(no_claim, !decode(TRIAL_BODY, NULL) && !job.id[0]);
    StationMarker incomplete = {NULL, "1111"};
    CHECK(incomplete_entry, !station_job_decode(TRIAL_BODY, &claim, &incomplete, 1, &job));
    CHECK(empty, rejected(CLAIM("")));
    claim.length--;
    CHECK(truncated, rejected(claim));
    claim = CLAIM(SERVER);
    memset(claim.bytes + claim.length, ' ', sizeof claim.bytes - claim.length);
    claim.length = sizeof claim.bytes;
    CHECK(full_buffer, decode(TRIAL_BODY, &claim) && !strcmp(job.id, JOB));
    claim.length++;
    CHECK(oversized, rejected(claim));
    CHECK(trailing, rejected(CLAIM(SERVER "{}")));
    CHECK(raw_nul, rejected(CLAIM(SERVER "\0^XA")));
    CHECK(inner_nul, rejected(CLAIM(BODY(JOB, "1111\0", "trial"))));
    CHECK(escaped_nul, rejected(CLAIM(BODY(JOB, "1111", "trial\\u0000"))));
    CHECK(control, rejected(CLAIM("\v" SERVER)));
    CHECK(missing, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"markerBits\":\"1111\"}")));
    CHECK(duplicate_fourth, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"markerBits\":\"1111\","
        "\"dictionaryVersion\":\"trial\",\"markerBits\":\"1111\"}")));
    CHECK(duplicate, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"jobId\":\"" JOB "\",\"markerBits\":\"1111\"}")));
    CHECK(escaped_key, rejected(CLAIM("{\"job\\u0049d\":\"" JOB "\",\"markerBits\":\"1111\",\"dictionaryVersion\":\"trial\"}")));
    CHECK(extra, rejected(CLAIM("{\"printer\":\"p\",\"jobId\":\"" JOB "\",\"markerBits\":\"1111\",\"dictionaryVersion\":\"trial\"}")));
    CHECK(foreign, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"markerBits\":\"1111\",\"dictionaryversion\":\"trial\"}")));
    CHECK(long_key, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"markerBits\":\"1111\",\"dictionaryVersionX\":\"trial\"}")));
    CHECK(number, rejected(CLAIM("{\"jobId\":\"" JOB "\",\"markerBits\":1111,\"dictionaryVersion\":\"trial\"}")));
    CHECK(bad_separator, rejected(CLAIM("{\"jobId\":\"" JOB "\" \"markerBits\":\"1111\",\"dictionaryVersion\":\"trial\"}")));
    CHECK(long_id, rejected(CLAIM(BODY(JOB "0", "1111", "trial"))));
    CHECK(short_id, rejected(CLAIM(BODY("a", "1111", "trial"))));
    CHECK(uuid4, rejected(CLAIM(BODY("01a2b378-bb04-4072-91df-cfcf6d1aa32c", "1111", "trial"))));
    CHECK(uppercase, rejected(CLAIM(BODY("01A2b378-bb04-7072-91df-cfcf6d1aa32c", "1111", "trial"))));
    CHECK(variant, rejected(CLAIM(BODY("01a2b378-bb04-7072-71df-cfcf6d1aa32c", "1111", "trial"))));
    CHECK(cross_pair, rejected(CLAIM(BODY(JOB, SAMPLE, "trial"))));
    CHECK(unknown_bits, rejected(CLAIM(BODY(JOB, "0001", "trial"))));
    CHECK(unknown_version, rejected(CLAIM(BODY(JOB, "1111", "trial2"))));
    CHECK(inject_id, rejected(CLAIM(BODY(JOB "^XZ", "1111", "trial"))));
    const StationJob cleared = {0};
#define INVALID(name, v, b) do { \
    StationMarker entry = {v, b}; \
    claim = CLAIM(BODY(JOB, b, v)); \
    memset(&job, 'x', sizeof job); \
    CHECK(name, !station_job_decode(TRIAL_BODY, &claim, &entry, 1, &job) && !memcmp(&job, &cleared, sizeof job)); \
} while (0)
    INVALID(inject_version, "trial~HS", "1111");
    INVALID(inject_bits, "trial", "1^XA");
    INVALID(nonbinary, "trial", "11a1");
    INVALID(nonbinary_suffix, "trial", "1111a");
    INVALID(nonbinary_middle, "trial", "111121111");
    INVALID(nonsquare, "trial", "111");
    INVALID(blank_bits, "trial", "");
    INVALID(blank_version, "", "1111");
    printf("%d tests, %d failed\n", tests, failures);
    return failures != 0;
}
