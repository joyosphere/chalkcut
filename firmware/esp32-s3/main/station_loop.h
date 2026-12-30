#pragma once
#include "station_cycle.h"
#include "station_provision.h"

enum { STATION_POLL_US = 5000000 };
typedef struct {
    char line[STATION_LINE_MAX];
    size_t used;
    int64_t next;
    bool checked, started, busy, stopped;
} StationLoop;

// Synchronous, single owner. Arguments are borrowed for one call. No retries.
// held: one station_hold_check at boot, true on unreadable or held.
// provision: station_provision on one complete LF line, static non-NULL
// reply only. A storage failure ends polling even if the old token reads OK.
// settings: one station_provision_read, token: one station_token_read,
// wipe the token locally. False on missing, invalid or unreadable: wait.
// start: station_net_start once with a persistent SNTP name. False stops
// polling for this boot. Never wait for connection or time sync here.
// ready: one station_net_ready sample, false defers the cycle.
// now: one monotonic microsecond sample in [0, INT64_MAX - 10000000].
// cycle: one station_cycle per station_cycle.h. Recheck readiness at claim
// and report, return TRIAL_UNKNOWN without I/O if lost. Set *entered only
// on send entry. Bound the entire send to 3 s within the 10 s window.
// Claim and report each have 5 s windows, plus local work and SDK overrun.
// Commit the device hold before send. Finish the new hold once, with
// OBS_CANDIDATE for this job on clear or OBS_UNKNOWN on any other exit.
// Return the cycle result unchanged. Only NO_JOB or CANDIDATE without
// hold_failed allows another cycle. Never retry a send or report.
// log: consume one safe line (<=127 chars), append LF, never echo inputs.
typedef struct {
    bool (*held)(void);
    const char *(*provision)(char *, size_t);
    bool (*settings)(StationSettings *);
    bool (*token)(void);
    bool (*start)(const char *ssid, const char *password);
    bool (*ready)(void);
    int64_t (*now)(void);
    CycleResult (*cycle)(const char *host, unsigned short port, bool *entered);
    void (*log)(const char *);
} StationLoopIO;

// Zero once per boot, one task per printer. Nested calls are ignored.
// Feed bytes 0..255 in order, -1 on idle. Never drop input on overflow.
// Continue provisioning after stop. A successful edit after start requires
// reboot. Only empty or candidate permits another poll, after 5 seconds.
void station_loop_step(StationLoop *loop, const StationLoopIO *io, int byte);
