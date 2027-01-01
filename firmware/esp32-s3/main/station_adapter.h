#pragma once
#include "station_cycle.h"
#include "station_token.h"

typedef enum { OUT_WAIT, OUT_DONE, OUT_FAILED } StationCompletion;
typedef struct { const char *bytes; size_t size; uint32_t source; } StationPacket;

// One printer and task. Zero last once per boot. now: monotonic microseconds
// as in station_cycle.h. All deadlines are absolute on that clock. No I/O
// call may block past its deadline, including when no callbacks arrive.
// The device now() requests cancellation of an overdue OUT before returning.
// submit: copy <=256 bytes into owned storage and submit once without waiting.
// False ONLY for definite refusal before submission. Tag 0 is print data;
// a nonzero tag names one ~HS query (the last IN number before submission).
// poll: service one bounded event slice. Return OUT_WAIT while pending,
// OUT_DONE only on full completion, OUT_FAILED on short write, loss or error.
// On timeout/error keep any outstanding buffer and callback state alive and
// untouched until callback, even after cancellation. Never retry or wait here.
// receive: one IN in order, bytes stable until next receive (even across OUT).
// True with NULL bytes and zero size is an idle tick; false on disconnect or
// error ends observation. Only the adapter increments last. Stamp source
// only for an unambiguous, exclusive exchange with that completed query:
// no earlier outstanding response, buffered bytes or pre-query IN. Use zero
// for unknown origin. Never infer a tag from arrival order alone.
typedef struct {
    uint32_t last;
    int64_t (*now)(void);
    bool (*submit)(const char *, size_t, uint32_t tag, int64_t deadline);
    StationCompletion (*poll)(int64_t deadline);
    bool (*receive)(int64_t deadline, StationPacket *);
    void (*attempt)(void); // Optional, nonblocking, once on label send entry.
    void (*failed)(void);  // Optional, nonblocking, before reporting a failed print attempt.
} StationDevice;

// One serialized read. False on any error. Scratch is wiped on either exit.
bool station_adapter_token(char scratch[STATION_TOKEN_LENGTH + 1]);
// Same ownership, windows and stop rules as station_loop.h and station_cycle.h.
// Provide the trusted markers, dedicated buffer, server with verified CA and
// writable entered. Each request gets one readiness check (5 s per request,
// plus SDK overrun). Set entered only for send entry (3 s in the 10 s window).
CycleResult station_adapter_cycle(StationDevice *device, StationServer server, const StationMarker *markers,
                                  size_t count, CycleBuffer *buf, bool *entered);
