#pragma once
#include "station_label.h"
#include "station_reply.h"

typedef enum {
    CYCLE_HELD, CYCLE_NO_JOB, CYCLE_CLAIM_UNKNOWN, CYCLE_INVALID_JOB,
    CYCLE_NOT_SENT, CYCLE_UNKNOWN, CYCLE_CANDIDATE
} CycleOutcome;
typedef struct { CycleOutcome outcome; char id[37]; bool recorded, hold_failed; } CycleResult;
typedef struct {
    StationClaim claim;
    StationJob job;
    char label[STATION_LABEL_SIZE];
    StationReplyParser parser;
} CycleBuffer;
typedef struct { const char *bytes; size_t size; uint32_t transfer; } CycleInput;

typedef struct {
    void *ctx;
    StationServer server;
    TrialResult (*claim)(StationServer, StationClaim *);
    TrialResult (*report)(StationServer, const char *, size_t);
    bool (*held)(void *);
    bool (*unidentified)(void *);
    bool (*hold)(void *, const char *);
    bool (*clear)(void *, const char *);
    StationSend send;
    int64_t (*now)(void *);
    bool (*read)(void *, int64_t deadline, CycleInput *);
    bool (*query)(void *, int64_t deadline);
    bool (*proven)(void *, uint32_t first, uint32_t last, int64_t query_us);
} CycleIO;

// Serialize per printer. Stop claiming this boot on CLAIM_UNKNOWN or hold_failed.
// Only our own new device hold can clear, for this ID on candidate. Existing
// holds stay. A candidate neither completes a job nor permits another print.
// The server returns no job until staff confirm both release conditions.
// Caller owns CycleBuffer (512 body, 1061 job, 4635 label, 92 parser bytes plus length/padding).
// Supply station_claim/report and synchronous operations. Windows total 20 s
// (5 claim + 10 from send entry + 5 report), plus local work and any blocking
// SDK overrun (e.g. DNS); no hard wall-time bound. Use monotonic us in [0, INT64_MAX - 10000000].
// Hold operations return true only on commit. Treat unreadable state as held.
// Respect the absolute deadline. Read one borrowed IN transfer (valid until
// next read), empty for tick, false on disconnect. Prove the entire range
// belongs to the confirmed query (0 for initial), never infer from order alone.
CycleResult station_cycle(const CycleIO *io, const StationMarker *markers, size_t count, CycleBuffer *buf);
