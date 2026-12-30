#pragma once
#include <stdbool.h>
#include <stddef.h>

// Bind the validated renderer output to its lowercase, NUL-terminated UUIDv7.
typedef struct {
    char id[37];
    const char *bytes;
    size_t size;
} StationPayload;

// Only an explicit refusal before submitting any bytes proves non-delivery.
// Short writes, disconnects and lost replies are TRANSFER_UNCERTAIN.
typedef enum { TRANSFER_UNCERTAIN, TRANSFER_ACCEPTED, REJECTED_BEFORE_SEND } StationTransfer;
typedef StationTransfer (*StationSend)(void *context, const StationPayload *payload);
typedef enum { DISPATCH_BLOCKED, DISPATCH_UNKNOWN, DISPATCH_NOT_SENT } StationResult;

// Caller serializes jobs, supplies current clearance and keeps bytes immutable.
// send consumes the borrowed payload synchronously, without retrying.
// BLOCKED skips this call. UNKNOWN includes duplicate or failed claims.
// No result establishes print completion or authorizes another send.
StationResult station_dispatch(const char *id, size_t length, bool printer_clear,
                               StationPayload payload, StationSend send, void *context);
