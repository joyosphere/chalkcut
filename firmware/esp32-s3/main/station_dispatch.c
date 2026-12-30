#include <string.h>
#include "station_attempt.h"
#include "station_dispatch.h"

StationResult station_dispatch(const char *id, size_t length, bool printer_clear,
                               StationPayload payload, StationSend send, void *context) {
    if (!printer_clear || !send || !payload.bytes || !payload.size) return DISPATCH_BLOCKED;
    if (!id || length != 36 || payload.id[36] || memcmp(id, payload.id, 36)) return DISPATCH_BLOCKED;

    esp_err_t claim = station_attempt_claim(payload.id, length);
    if (claim == ESP_ERR_INVALID_ARG) return DISPATCH_BLOCKED;
    if (claim != ESP_OK) return DISPATCH_UNKNOWN;
    if (send(context, &payload) == REJECTED_BEFORE_SEND) return DISPATCH_NOT_SENT;
    return DISPATCH_UNKNOWN;
}
