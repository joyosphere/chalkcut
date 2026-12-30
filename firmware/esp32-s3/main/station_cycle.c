#include "station_cycle.h"
#include <string.h>

typedef struct { const CycleIO *io; int64_t start; } Transmission;

static StationTransfer transmit(void *ctx, const StationPayload *payload) {
    Transmission *tx = ctx;
    tx->start = tx->io->now(tx->io->ctx);
    return tx->io->send(tx->io->ctx, payload);
}

static bool candidate(const CycleIO *io, CycleBuffer *buf, int64_t start) {
    void *ctx = io->ctx;
    StationObservation state = station_observation_start(buf->job.id, 36, start);
    buf->parser = (StationReplyParser){0};
    StationReply reply;
    int64_t deadline = start + 10000000, query_us = 0;
    uint32_t after = 0;
    StationAction action = station_observe(&state, (StationEvent){.kind=OBS_TICK, .at_us=io->now(ctx)});
    while (action == OBS_WAIT) {
        CycleInput in = {0};
        bool online = io->read(ctx, deadline, &in);
        int64_t at = io->now(ctx);
        action = station_observe(&state, (StationEvent){.kind=online ? OBS_TICK : OBS_DISCONNECTED, .at_us=at});
        for (size_t i = 0; action == OBS_WAIT && i < in.size; i++) {
            if (!station_reply_byte(&buf->parser, in.bytes[i], in.transfer, &reply)) continue;
            StationEvent e = reply.event;
            e.at_us = at;
            if (e.kind == OBS_HS_CLEAN || e.kind == OBS_HS_PENDING || e.kind == OBS_HS_ERROR) {
                if ((query_us && reply.first <= after) || !io->proven(ctx, reply.first, reply.last, query_us))
                    e.kind = OBS_MALFORMED;
                else e.query_us = query_us;
                // Keep the arrival time, but require proof before the same deadline.
                int64_t checked = io->now(ctx);
                if (checked >= deadline) e = (StationEvent){.kind=OBS_TICK, .at_us=checked};
            }
            action = station_observe(&state, e);
            if (action == OBS_QUERY_HS) {
                after = in.transfer;
                bool sent = io->query(ctx, deadline);
                query_us = io->now(ctx);
                action = station_observe(&state, (StationEvent){
                    .kind=sent ? OBS_HS_SENT : OBS_DISCONNECTED, .at_us=query_us});
            }
        }
    }
    return !station_reply_end(&buf->parser, &reply) && action == OBS_CANDIDATE;
}

CycleResult station_cycle(const CycleIO *io, const StationMarker *markers, size_t count, CycleBuffer *buf) {
    void *ctx = io->ctx;
    CycleResult result = {.outcome=CYCLE_HELD};
    if (io->held(ctx)) return result;
    TrialResult claim = io->claim(io->server, &buf->claim);
    if (claim != TRIAL_BODY) {
        result.outcome = claim == TRIAL_EMPTY ? CYCLE_NO_JOB : CYCLE_CLAIM_UNKNOWN;
        return result;
    }
    result.outcome = CYCLE_INVALID_JOB;
    if (!station_job_decode(claim, &buf->claim, markers, count, &buf->job)) {
        result.hold_failed = !io->unidentified(ctx);
        return result;
    }
    memcpy(result.id, buf->job.id, sizeof result.id);
    StationPayload payload;
    size_t size = station_label(&buf->job, buf->label, sizeof buf->label, &payload);
    result.hold_failed = !io->hold(ctx, result.id);
    if (!size) return result;
    result.outcome = CYCLE_NOT_SENT;
    if (result.hold_failed) return result;

    // UNKNOWN can also mean a failed attempt claim. Only transmit sets start.
    Transmission tx = {io, -1};
    StationResult dispatch = station_dispatch(result.id, 36, true, payload, transmit, &tx);
    if (dispatch == DISPATCH_UNKNOWN) {
        result.outcome = CYCLE_UNKNOWN;
        if (tx.start >= 0 && candidate(io, buf, tx.start)) {
            result.outcome = CYCLE_CANDIDATE;
            result.hold_failed = !io->clear(ctx, result.id);
        }
    }
    if (tx.start >= 0) result.recorded = io->report(io->server, result.id, 36) == TRIAL_RECORDED;
    return result;
}
