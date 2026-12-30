#include <ctype.h>
#include <stdlib.h>
#include <string.h>
#include "station_provision.h"
#include "station_token.h"

enum { SSID, PASS, HOST, TOKEN, COUNT };
static const char *const keys[] = {"ssid", "pass", "host", "token"};
static const size_t limits[] = {32, 63, 259, STATION_TOKEN_LENGTH};
static bool blocked[COUNT];

static unsigned short port(const char *host) {
    const char *p = host;
    for (;;) {
        const char *start = p;
        while (isalnum((unsigned char)*p) || *p == '-') p++;
        if (p == start || p-start > 63 || *start == '-' || p[-1] == '-') return 0;
        if (*p != '.') break;
        p++;
    }
    if (p-host > 253 || *p++ != ':' || strlen(p) > 5 || p[strspn(p, "0123456789")]) return 0;
    unsigned long number = strtoul(p, NULL, 10);
    return number <= 65535 ? number : 0;
}

static bool valid(int i, const char *v, size_t n) {
    if (!n || n > limits[i] || (i == PASS && n < 8)) return false;
    for (size_t j = 0; j < n; j++) {
        unsigned char c = v[j];
        if (c < 32 || c == 127 || (i == PASS && c > 126)) return false;
    }
    if (i == TOKEN) return n == limits[i] && strspn(v, "0123456789abcdef") == n;
    return i != HOST || port(v);
}

static esp_err_t read_key(int i, char *v) {
    if (blocked[i]) return ESP_ERR_INVALID_RESPONSE;
    if (i == TOKEN) return station_token_read(v);
    nvs_handle_t h;
    esp_err_t err = nvs_open("cc_net", NVS_READONLY, &h);
    if (err != ESP_OK) return err;
    size_t n = limits[i];
    err = nvs_get_blob(h, keys[i], v, &n);
    nvs_close(h);
    if (err != ESP_OK) return err;
    v[n] = 0;
    return valid(i, v, n) ? ESP_OK : ESP_ERR_INVALID_RESPONSE;
}

bool station_provision_read(StationSettings *out) {
    if (!out) return false;
    memset(out, 0, sizeof *out);
    if (blocked[TOKEN] || read_key(SSID, out->ssid) || read_key(PASS, out->password) || read_key(HOST, out->host)) {
        memset(out, 0, sizeof *out);
        return false;
    }
    out->port = port(out->host);
    *strchr(out->host, ':') = 0;
    return true;
}

static esp_err_t store(int i, const char *v) {
    if (i == TOKEN) return v ? station_token_write(v, strlen(v)) : station_token_clear();
    nvs_handle_t h;
    esp_err_t err = nvs_open("cc_net", NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = v ? nvs_set_blob(h, keys[i], v, strlen(v)) : nvs_erase_key(h, keys[i]);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

static const char *status_line(void) {
    static char reply[32];
    char v[260];
    reply[0] = 0;
    for (int i = 0; i < COUNT; i++) {
        esp_err_t err = read_key(i, v);
        for (size_t j = 0; j < sizeof v; j++) ((volatile char *)v)[j] = 0;
        if (err && err != ESP_ERR_NVS_NOT_FOUND) return "storage failed";
        if (i) strcat(reply, ",");
        strcat(reply, err ? "not set" : "set");
    }
    return reply;
}

const char *station_provision(char *line, size_t n) {
    static bool draining;
    bool discard = draining;
    draining = !n || line[n-1] != '\n';
    if (discard) return NULL;
    if (n > STATION_LINE_MAX) return "too long";
    if (draining || memchr(line, 0, n)) return "malformed value";
    line[n-1] = 0;
    if (!strcmp(line, "status")) return status_line();
    bool clear = !strncmp(line, "clear ", 6);
    char *key = clear ? line+6 : line;
    char *v = clear ? NULL : strchr(line, ' ');
    if (v) *v++ = 0;
    bool all = clear && !strcmp(key, "all");
    bool failed = false;
    for (int i = 0; i < COUNT; i++) {
        if (!all && strcmp(key, keys[i])) continue;
        if (!clear && !v) return "malformed value";
        if (v && strlen(v) > limits[i]) return "too long";
        if (v && !valid(i, v, strlen(v))) return "malformed value";
        esp_err_t err = store(i, v);
        if (err && (v || err != ESP_ERR_NVS_NOT_FOUND)) {
            failed = true;
            if (v) err = store(i, NULL); // Invalidate this key only, even on commit failure.
        }
        blocked[i] = err && err != ESP_ERR_NVS_NOT_FOUND;
        if (!all) return failed ? "storage failed" : "ok";
    }
    if (!all) return "unknown command";
    return failed ? "storage failed" : "ok";
}
