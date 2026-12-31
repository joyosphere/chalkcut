#pragma once
#include "station_adapter.h"
#ifdef ESP_PLATFORM
#include "usb/usb_host.h"
#endif

// Bind once, before use. Dedicated transfers with device and endpoints set:
// OUT capacity >=256, IN num_bytes = one maximum packet. Keep both for boot.
// After an unknown result, reboot to reset source tracking.
// Set gone from the client's disconnect callback on the same task.
typedef struct {
    usb_host_client_handle_t client;
    usb_transfer_t *in, *out;
    bool gone;
} StationPort;
extern StationPort station_port;
extern StationDevice station_usb;
bool station_usb_ready(void (*restart)(void));
