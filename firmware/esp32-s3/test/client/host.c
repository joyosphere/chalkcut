#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "esp_tls.h"
#include "esp_timer.h"
#include "station_client.h"
#include "station_token.h"

#define JOB "01a2b378-bb03-7ec1-9a89-9f9915c63bda"
#define EMPTY "HTTP/1.1 204 No Content\r\n\r\n"
#define OK "HTTP/1.1 200 OK\r\nContent-Length: "
#define CHUNK "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
static const StationServer server = {"trial.example", "synthetic CA", 8443};
static const char json[] = "{\"jobId\":\"" JOB "\",\"markerBits\":\"01\",\"dictionaryVersion\":\"v1\"}";
static StationClaim claim;
static int failures, tests, connections, closed, writes, tokens, tls, fragment;
static int64_t now;
static const char *reply, *path;
static enum { NORMAL, MISSING, UNTRUSTED, SHORT, INTERRUPT, LATE, SLOW_CONNECT } fault;

int64_t esp_timer_get_time(void) { return now; }
esp_err_t station_token_read(char *out) {
    if (fault == MISSING) return ESP_ERR_NVS_NOT_FOUND;
    memset(out, 'a' + tokens++ % 6, 64);
    out[64] = 0;
    return ESP_OK;
}
esp_tls_t *esp_tls_init(void) { return &tls; }
int esp_tls_conn_new_sync(const char *host, int length, int port, const esp_tls_cfg_t *cfg, esp_tls_t *t) {
    assert(t == &tls && !strcmp(host, server.host) && length == (int)strlen(host) && port == server.port);
    assert(!cfg->skip_common_name && !cfg->common_name && !cfg->is_plain_tcp);
    assert(cfg->cacert_bytes == strlen(server.ca_pem) + 1 && !memcmp(cfg->cacert_buf, server.ca_pem, cfg->cacert_bytes));
    assert(cfg->timeout_ms > 0 && cfg->timeout_ms <= 5000);
    if (fault == SLOW_CONNECT) now += 5000000;
    connections++;
    return fault == UNTRUSTED ? -1 : 1;
}
ssize_t esp_tls_conn_write(esp_tls_t *t, const void *buf, size_t n) {
    char expected[512], token[65] = {0};
    assert(t == &tls && tokens && fault != UNTRUSTED);
    memset(token, 'a' + (tokens - 1) % 6, 64);
    int size = snprintf(expected, sizeof expected, "POST %s HTTP/1.1\r\nHost: trial.example:8443\r\n"
        "Authorization: Bearer %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", path, token);
    assert(size == (int)n && !memcmp(buf, expected, n));
    writes++;
    return (ssize_t)n - (fault == SHORT);
}
ssize_t esp_tls_conn_read(esp_tls_t *t, void *buf, size_t n) {
    assert(t == &tls && fault != SHORT && n > 0);
    if (fault == LATE) now += 5000000;
    if (!*reply && fault == INTERRUPT) return -1;
    if (fragment && n > (size_t)fragment) n = fragment;
    if (n > strlen(reply)) n = strlen(reply);
    memcpy(buf, reply, n);
    reply += n;
    return n;
}
int esp_tls_conn_destroy(esp_tls_t *t) { assert(t == &tls); closed++; return 0; }

static bool receive(const char *wire, TrialResult expected, const char *body) {
    reply = wire;
    path = "/trial/claim";
    int before = writes, reads = tokens;
    memset(&claim, 1, sizeof claim);
    return station_claim(server, &claim) == expected && writes == before + 1 && tokens == reads + 1 &&
        claim.length == strlen(body) && !memcmp(claim.bytes, body, claim.length) && closed == connections;
}
static bool report(const char *wire, TrialResult expected) {
    reply = wire;
    path = "/trial/attempt/" JOB;
    int before = writes, reads = tokens;
    return station_report(server, JOB, 36) == expected && writes == before + 1 && tokens == reads + 1;
}
#define CHECK(name, ...) do { tests++; if (!(__VA_ARGS__)) { \
    fprintf(stderr, "%s:%d %s: %s\n", __FILE__, __LINE__, #name, #__VA_ARGS__); failures++; } } while (0)

int main(void) {
    char wire[2500], body[514];
    fault = MISSING;
    CHECK(missing_token, station_claim(server, &claim) == TRIAL_UNKNOWN && !connections && !writes);
    fault = NORMAL;
    CHECK(no_ca, station_claim((StationServer){"trial.example", "", 8443}, &claim) == TRIAL_UNKNOWN && !connections);
    CHECK(unsafe_host, station_claim((StationServer){"trial.example/\r\n", server.ca_pem, 8443}, &claim) == TRIAL_UNKNOWN && !connections);
    CHECK(bad_id, station_report(server, JOB "/x", 38) == TRIAL_UNKNOWN &&
        station_report(server, NULL, 36) == TRIAL_UNKNOWN && !connections);
    char id[] = JOB;
    const int at[] = {0, 8, 14, 19, 35, 5};
    for (int i = 0; i < 6; i++) {
        memcpy(id, JOB, 36);
        id[at[i]] = "A147/"[i];
        CHECK(noncanonical, station_report(server, id, 36) == TRIAL_UNKNOWN && !connections);
    }
    CHECK(no_target, station_claim(server, NULL) == TRIAL_UNKNOWN &&
        station_claim((StationServer){0}, &claim) == TRIAL_UNKNOWN && !connections);
    CHECK(no_port, station_claim((StationServer){server.host, server.ca_pem, 0}, &claim) == TRIAL_UNKNOWN && !connections);
    fault = UNTRUSTED;
    CHECK(bad_trust, station_claim(server, &claim) == TRIAL_UNKNOWN && connections == 1 && !writes && closed == 1);
    fault = SLOW_CONNECT;
    CHECK(late_connect, station_claim(server, &claim) == TRIAL_UNKNOWN && connections == 2 && !writes);
    fault = SHORT;
    CHECK(short_write, receive(EMPTY, TRIAL_UNKNOWN, ""));
    fault = INTERRUPT;
    CHECK(interruption, receive(OK "4\r\n\r\nab", TRIAL_UNKNOWN, ""));
    fault = LATE;
    CHECK(deadline, receive(EMPTY, TRIAL_UNKNOWN, ""));
    fault = NORMAL;
    fragment = 3;
    snprintf(wire, sizeof wire, OK "%zu\r\n\r\n%s", strlen(json), json);
    CHECK(raw_claim, receive(wire, TRIAL_BODY, json));
    CHECK(chunked, receive(CHUNK "2\r\n{}\r\n0\r\n\r\n", TRIAL_BODY, "{}"));
    CHECK(incomplete_chunk, receive(CHUNK "2\r\n{}\r\n", TRIAL_UNKNOWN, ""));
    CHECK(no_job, receive(EMPTY, TRIAL_EMPTY, ""));
    CHECK(recorded, report(EMPTY, TRIAL_RECORDED));
    CHECK(wrong_status, report(wire, TRIAL_UNKNOWN));
    fragment = 0;
    CHECK(redirect, report("HTTP/1.1 307 Redirect\r\nLocation: https://other.example/\r\n\r\n", TRIAL_UNKNOWN));
    CHECK(denied, receive("HTTP/1.1 403 Forbidden\r\n\r\n", TRIAL_UNKNOWN, ""));
    CHECK(storage_error, report("HTTP/1.1 503 Error\r\n\r\n", TRIAL_UNKNOWN));
    CHECK(extra_bytes, report(EMPTY "x", TRIAL_UNKNOWN));
    CHECK(nonempty, receive("HTTP/1.1 204 Empty\r\nContent-Length: 1\r\n\r\nx", TRIAL_UNKNOWN, ""));
    CHECK(chunked_204, report("HTTP/1.1 204 Empty\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n", TRIAL_UNKNOWN));
    CHECK(malformed, receive("HTTP/1.1 200 OK\r\nContent-Length: bad\r\n\r\na", TRIAL_UNKNOWN, ""));
    CHECK(truncated, receive(OK "3\r\n\r\n{}", TRIAL_UNKNOWN, ""));
    CHECK(empty_body, receive(OK "0\r\n\r\n", TRIAL_UNKNOWN, ""));
    memset(body, 'x', 513);
    body[513] = 0;
    snprintf(wire, sizeof wire, OK "513\r\n\r\n%s", body);
    CHECK(oversize, receive(wire, TRIAL_UNKNOWN, ""));
    body[512] = 0;
    snprintf(wire, sizeof wire, OK "512\r\n\r\n%s", body);
    CHECK(exact_limit, receive(wire, TRIAL_BODY, body));
    snprintf(wire, sizeof wire, "HTTP/1.1 204 Empty\r\nX: %2100s\r\n\r\n", "x");
    CHECK(header_limit, receive(wire, TRIAL_UNKNOWN, ""));
    CHECK(cleanup, closed == connections && connections == writes + 2);
    printf("%d tests, %d failed\n", tests, failures);
    return failures != 0;
}
