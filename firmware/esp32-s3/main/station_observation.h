#pragma once
#include <stddef.h>
#include <stdint.h>

typedef enum {
    OBS_MALFORMED, OBS_DISCONNECTED, OBS_TICK, OBS_HV, OBS_HS_SENT,
    OBS_HS_CLEAN, OBS_HS_PENDING, OBS_HS_ERROR
} StationEventKind;

typedef struct {
    StationEventKind kind;
    int64_t at_us;
    int64_t query_us; // HS: proven origin (HS_SENT time), zero for initial status.
    const char *id;   // HV: exact bytes, no terminator required.
    size_t length;
} StationEvent;

typedef struct {
    enum { OBS_STOPPED, OBS_WAIT_HV, OBS_NEED_HS, OBS_WAIT_HS } phase;
    int64_t start_us, last_us, evidence_us;
    char job[36];
} StationObservation;

typedef enum { OBS_UNKNOWN, OBS_WAIT, OBS_QUERY_HS, OBS_CANDIDATE } StationAction;

// Start once at the first print transmission. Feed events serially in monotonic
// microseconds, including a deadline tick on silence. Never restart on timeout.
StationObservation station_observation_start(const char *id, size_t length, int64_t start_us);

// QUERY_HS asks only for a new status query. Report HS_SENT after sending it.
// If a frame cannot be attributed to one query, report MALFORMED.
// CANDIDATE is a one-time observation, never completion or permission to print.
StationAction station_observe(StationObservation *state, StationEvent event);
