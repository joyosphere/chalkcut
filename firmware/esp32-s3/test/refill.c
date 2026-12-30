// A new process per boot. Only committed key files survive in the shared trial directory.
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "trial.h"

static const char *reply, *stop = "none";
static int writes;
static bool pending, committed;
int64_t completed_us;
int64_t now_us(void) { return 1; }
bool video_begin(void) { assert(committed); return true; }
bool video_end(void) { return true; }
void report_marker(int64_t request, bool ok) { assert(request == 1 && ok); }
void report(Observation o, const char *reason) { assert(o.match == !strcmp(reason, "window")); stop = reason; }

int nvs_get_str(nvs_handle_t h, const char *key, char *value, size_t *length) {
    assert(h == 1 && !strcmp(key, ATTEMPT) && !value && length);
    FILE *saved = fopen(key, "r");
    if (!saved) return ESP_ERR_NVS_NOT_FOUND;
    fclose(saved);
    return 0;
}
int nvs_set_str(nvs_handle_t h, const char *key, const char *value) {
    assert(h == 1 && !strcmp(key, ATTEMPT) && !strcmp(value, JOB));
    pending = true;
    return 0;
}
int nvs_commit(nvs_handle_t h) {
    assert(h == 1 && pending && !writes);
    FILE *saved = fopen(ATTEMPT, "wx");
    assert(saved && fputs(JOB, saved) >= 0 && !fclose(saved));
    committed = true;
    return 0;
}
int bulk(uint8_t ep, const char *data, int length) {
    assert(committed && ep == 2 && data);
    completed_us = ++writes + 1;
    return length;
}
int receive(const Printer *p, int64_t until, const uint8_t **data) {
    assert(p->in == 0x84 && completed_us < until);
    if (!*reply) return 0;
    *data = (const uint8_t *)reply++;
    ++completed_us;
    return 1;
}
int main(int argc, char **argv) {
    assert(argc == 3);
    Printer p = {.in = 0x84, .in_mps = 64, .out = 2, .armed = true};
    reply = argv[2];
    Result result = button(&p, true, 1, argv[1]);
    printf("%s %d %s", result == UNKNOWN ? "unknown" : result == NOT_SENT ? "denied" : "idle", writes, stop);
}
