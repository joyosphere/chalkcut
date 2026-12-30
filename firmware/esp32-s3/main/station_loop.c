#include "station_loop.h"
#include <stdio.h>
#include <string.h>

static void record(const StationLoopIO *io, CycleResult r, bool entered) {
    static const char *const names[] = {
        "held: staff confirmation needed", "empty", "claim unknown", "invalid", "not sent", "unknown", "candidate"
    };
    char msg[128];
    snprintf(msg, sizeof msg, "%s id=%s recorded=%d entered=%d%s",
             names[r.outcome], r.id, r.recorded, entered, r.hold_failed ? " hold failed" : "");
    io->log(msg);
}

static void wipe(void *p, size_t n) {
    while (n) ((volatile char *)p)[--n] = 0;
}

static void input(StationLoop *loop, const StationLoopIO *io, int byte) {
    bool full = loop->used == STATION_LINE_MAX;
    if (!full) loop->line[loop->used++] = (char)byte;
    if (byte != '\n') return;
    const char *reply = full ? "too long" : io->provision(loop->line, loop->used);
    wipe(loop->line, sizeof loop->line);
    loop->used = 0;
    if (!strcmp(reply, "storage failed") || (loop->started && !strcmp(reply, "ok"))) loop->stopped = true;
    io->log(reply);
}

static void poll(StationLoop *loop, const StationLoopIO *io, StationSettings *s) {
    if (loop->stopped) return;
    if (loop->started && io->now() < loop->next) return;
    if (!io->settings(s) || !*s->ssid || !*s->host || !s->port ||
        strlen(s->password) < 8 || !io->token()) return;
    if (!loop->started) {
        loop->started = io->start(s->ssid, s->password);
        loop->stopped = !loop->started;
        return;
    }
    if (!io->ready()) return;
    bool entered = false;
    CycleResult r = io->cycle(s->host, s->port, &entered);
    record(io, r, entered);
    if (r.hold_failed || (r.outcome != CYCLE_NO_JOB && r.outcome != CYCLE_CANDIDATE))
        loop->stopped = true;
    else loop->next = io->now() + STATION_POLL_US;
}

void station_loop_step(StationLoop *loop, const StationLoopIO *io, int byte) {
    if (loop->busy) return;
    loop->busy = true;
    if (!loop->checked) {
        loop->checked = true;
        if (io->held()) {
            loop->stopped = true;
            io->log("held: staff confirmation needed");
        }
    }
    if (byte >= 0) input(loop, io, byte);
    else if (!loop->used) {
        StationSettings s;
        poll(loop, io, &s);
        wipe(&s, sizeof s);
    }
    loop->busy = false;
}
