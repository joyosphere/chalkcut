#include "station_adapter.h"
#include "station_net.h"

typedef struct {
    StationDevice *device;
    bool *entered, active, sent;
    int64_t sample, query_us;
    uint32_t tag, unproven;
} Attempt;

bool station_adapter_token(char scratch[STATION_TOKEN_LENGTH + 1]) {
    bool valid = station_token_read(scratch) == ESP_OK;
    for (size_t i = 0; i <= STATION_TOKEN_LENGTH; i++) ((volatile char *)scratch)[i] = 0;
    return valid;
}

static TrialResult claim(StationServer s, StationClaim *out) {
    return station_net_ready() ? station_claim(s, out) : TRIAL_UNKNOWN;
}

static TrialResult report(StationServer s, const char *id, size_t n) {
    return station_net_ready() ? station_report(s, id, n) : TRIAL_UNKNOWN;
}

static bool held(void *ctx) {
    Attempt *a = ctx;
    char id[37];
    return station_hold_check(&a->device->hold, id);
}

static bool unidentified(void *ctx) {
    Attempt *a = ctx;
    return station_hold_unidentified(&a->device->hold);
}

static bool hold(void *ctx, const char *id) {
    Attempt *a = ctx;
    a->active = station_hold_set(&a->device->hold, id, 36);
    return a->active;
}

static bool clear(void *ctx, const char *id) {
    Attempt *a = ctx;
    a->active = false;
    return station_hold_finish(&a->device->hold, id, 36, OBS_CANDIDATE);
}

// Capture the cycle's own samples at send entry and after each confirmed query.
static int64_t now(void *ctx) {
    Attempt *a = ctx;
    a->sample = a->device->now();
    if (a->tag && !a->query_us) a->query_us = a->sample;
    return a->sample;
}

static StationTransfer write_out(StationDevice *d, const char *bytes, size_t n, uint32_t tag, int64_t end) {
    for (size_t offset = 0; offset < n;) {
        size_t chunk = n - offset > 256 ? 256 : n - offset;
        if (d->now() >= end) return TRANSFER_UNCERTAIN;
        if (!d->submit(bytes + offset, chunk, tag, end))
            return offset ? TRANSFER_UNCERTAIN : REJECTED_BEFORE_SEND;
        StationCompletion result = OUT_WAIT;
        while (result == OUT_WAIT && d->now() < end) result = d->poll(end);
        if (result != OUT_DONE || d->now() >= end) return TRANSFER_UNCERTAIN;
        offset += chunk;
    }
    return TRANSFER_ACCEPTED;
}

static StationTransfer send_label(void *ctx, const StationPayload *p) {
    Attempt *a = ctx;
    *a->entered = true;
    StationTransfer result = write_out(a->device, p->bytes, p->size, 0, a->sample + 3000000);
    a->sent = result == TRANSFER_ACCEPTED;
    return result;
}

static bool query(void *ctx, int64_t end) {
    Attempt *a = ctx;
    uint32_t tag = a->device->last;
    if (!tag || write_out(a->device, "~HS", 3, tag, end) != TRANSFER_ACCEPTED) return false;
    a->tag = tag;
    a->query_us = 0;
    return true;
}

static bool read_in(void *ctx, int64_t end, CycleInput *in) {
    Attempt *a = ctx;
    StationDevice *d = a->device;
    StationPacket packet = {0};
    if (!a->sent || d->last == UINT32_MAX || d->now() >= end || !d->receive(end, &packet)) return false;
    if (!packet.bytes) return !packet.size;
    *in = (CycleInput){packet.bytes, packet.size, ++d->last};
    if (packet.source != a->tag) a->unproven = d->last;
    return true;
}

// Replies end in the current IN. The last mismatch excludes every range crossing it.
static bool proven(void *ctx, uint32_t first, uint32_t last, int64_t query_us) {
    Attempt *a = ctx;
    return a->tag && query_us == a->query_us && first > a->tag &&
           first > a->unproven && first <= last && last == a->device->last;
}

CycleResult station_adapter_cycle(StationDevice *device, StationServer server, const StationMarker *markers,
                                  size_t count, CycleBuffer *buf, bool *entered) {
    *entered = false;
    Attempt a = {.device=device, .entered=entered};
    CycleIO io = {&a, server, claim, report, held, unidentified, hold, clear,
                  send_label, now, read_in, query, proven};
    CycleResult result = station_cycle(&io, markers, count, buf);
    if (a.active) station_hold_finish(&device->hold, result.id, 36, OBS_UNKNOWN);
    return result;
}
