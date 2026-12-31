#include <stdio.h>
#include "esp_tls.h"
#include "esp_timer.h"
#include "http_parser.h"
#include "station_client.h"
#include "station_id.h"
#include "station_token.h"

#if defined(ESP_PLATFORM) && !CONFIG_MBEDTLS_HAVE_TIME_DATE
#error Enable certificate date checks and synchronize the station clock before use
#endif

static int collect(http_parser *p, const char *bytes, size_t n) {
    StationClaim *out = p->data;
    if (!out || p->status_code != 200 || n > sizeof out->bytes - out->length) return -1;
    memcpy(out->bytes + out->length, bytes, n);
    out->length += n;
    return 0;
}

static int complete(http_parser *p) {
    http_parser_pause(p, 1); // Stop at the first message, even on a persistent connection.
    return 0;
}

static TrialResult response(esp_tls_t *tls, StationClaim *out, int64_t deadline) {
    const http_parser_settings callbacks = {.on_body = collect, .on_message_complete = complete};
    http_parser parser = {0};
    http_parser_init(&parser, HTTP_RESPONSE);
    parser.data = out;
    char buffer[256];
    for (size_t left = 2048; left && esp_timer_get_time() < deadline;) {
        ssize_t n = esp_tls_conn_read(tls, buffer, left < sizeof buffer ? left : sizeof buffer);
        if (n <= 0 || esp_timer_get_time() >= deadline) break;
        left -= n;
        if (http_parser_execute(&parser, &callbacks, buffer, n) != (size_t)n || parser.upgrade) break;
        if (HTTP_PARSER_ERRNO(&parser) == HPE_PAUSED) {
            if (parser.status_code == 204 && !(parser.flags & F_CHUNKED))
                return out ? TRIAL_EMPTY : TRIAL_RECORDED;
            if (parser.status_code == 200 && out && out->length) return TRIAL_BODY;
            break;
        }
        if (HTTP_PARSER_ERRNO(&parser) != HPE_OK) break;
    }
    return TRIAL_UNKNOWN;
}

static TrialResult post(StationServer server, const char *path, StationClaim *out) {
    char token[STATION_TOKEN_LENGTH + 1], request[512];
    TrialResult result = TRIAL_UNKNOWN;
    const char *host = server.host;
    if (!host || !*host || !server.port || !server.ca_pem || !*server.ca_pem ||
        host[strspn(host, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-")])
        goto cleanup;
    if (station_token_read(token) != ESP_OK) goto cleanup;
    int n = snprintf(request, sizeof request, "POST %s HTTP/1.1\r\nHost: %s:%u\r\n"
        "Authorization: Bearer %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        path, host, (unsigned)server.port, token);
    if (n <= 0 || n >= (int)sizeof request) goto cleanup;
    esp_tls_cfg_t cfg = {
        .cacert_buf = (const unsigned char *)server.ca_pem, .cacert_bytes = strlen(server.ca_pem) + 1,
        .skip_common_name = false, .timeout_ms = 5000,
    };
    esp_tls_t *tls = esp_tls_init();
    if (!tls) goto cleanup;
    int64_t deadline = esp_timer_get_time() + cfg.timeout_ms * 1000;
    if (esp_tls_conn_new_sync(host, strlen(host), server.port, &cfg, tls) == 1 &&
        esp_timer_get_time() < deadline && esp_tls_conn_write(tls, request, n) == n)
        result = response(tls, out, deadline);
    esp_tls_conn_destroy(tls);
cleanup:
    for (size_t i = 0; i < sizeof token; i++) ((volatile char *)token)[i] = 0;
    for (size_t i = 0; i < sizeof request; i++) ((volatile char *)request)[i] = 0;
    return result;
}

TrialResult station_claim(StationServer server, StationClaim *out) {
    if (!out) return TRIAL_UNKNOWN;
    out->length = 0;
    TrialResult result = post(server, "/trial/claim", out);
    if (result != TRIAL_BODY) *out = (StationClaim){0};
    return result;
}

TrialResult station_report(StationServer server, const char *id, size_t length) {
    if (!id || length != 36 || !station_uuid7(id)) return TRIAL_UNKNOWN;
    char path[sizeof "/trial/attempt/" + 36];
    snprintf(path, sizeof path, "/trial/attempt/%.36s", id);
    return post(server, path, NULL);
}
