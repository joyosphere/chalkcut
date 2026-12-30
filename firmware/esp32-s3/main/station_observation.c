#include "station_observation.h"
#include "station_id.h"
#include <string.h>

enum { OBS_WINDOW_US = 10000000 };

StationObservation station_observation_start(const char *id, size_t length, int64_t start_us) {
    StationObservation s = {0};
    if (!id || length != sizeof s.job || !station_uuid7(id) || start_us < 0) return s;
    memcpy(s.job, id, length);
    s.start_us = s.last_us = s.evidence_us = start_us;
    s.phase = OBS_WAIT_HV;
    return s;
}

static StationAction stop(StationObservation *s) {
    s->phase = OBS_STOPPED;
    return OBS_UNKNOWN;
}

StationAction station_observe(StationObservation *s, StationEvent e) {
    if (s->phase == OBS_STOPPED || e.at_us < s->last_us ||
        e.at_us - s->start_us >= OBS_WINDOW_US) return stop(s);
    s->last_us = e.at_us;
    if (e.kind != OBS_HV && (e.id || e.length)) return stop(s);
    if (e.query_us && e.kind != OBS_HS_CLEAN && e.kind != OBS_HS_PENDING &&
        e.kind != OBS_HS_ERROR) return stop(s);
    if (e.kind == OBS_TICK) return OBS_WAIT;
    if (e.at_us <= s->evidence_us) return stop(s);

    if (s->phase == OBS_WAIT_HV) {
        // One error-free initial status, clean or still printing, is skipped: it is
        // never evidence and cannot replace the query that follows the matching HV.
        if ((e.kind == OBS_HS_CLEAN || e.kind == OBS_HS_PENDING) && !e.query_us &&
            s->evidence_us == s->start_us) {
            s->evidence_us = e.at_us;
            return OBS_WAIT;
        }
        if (e.kind != OBS_HV || !e.id || e.length != sizeof s->job ||
            memcmp(s->job, e.id, sizeof s->job)) return stop(s);
        s->phase = OBS_NEED_HS;
        s->evidence_us = e.at_us;
        return OBS_QUERY_HS;
    }

    if (s->phase == OBS_NEED_HS && e.kind == OBS_HS_SENT) {
        s->phase = OBS_WAIT_HS;
        s->evidence_us = e.at_us;
        return OBS_WAIT;
    }
    if (s->phase != OBS_WAIT_HS || e.query_us != s->evidence_us) return stop(s);
    if (e.kind == OBS_HS_PENDING) {
        s->phase = OBS_NEED_HS;
        s->evidence_us = e.at_us;
        return OBS_QUERY_HS;
    }
    s->phase = OBS_STOPPED;
    return e.kind == OBS_HS_CLEAN ? OBS_CANDIDATE : OBS_UNKNOWN;
}
