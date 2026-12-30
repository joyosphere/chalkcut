#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include "nvs.h"

#include "label.h"
typedef struct { uint8_t interface, in, out, in_mps; bool armed; } Printer;
typedef enum { IDLE, NOT_SENT, UNKNOWN } Result;
bool zd421(const uint8_t *product);
bool hs_framed(const uint8_t *data, size_t length);
bool select_printer(Printer *p, const uint8_t *cfg, size_t size);
Result button(Printer *p, bool pressed, nvs_handle_t store, const char *id);
enum { REJECTED = -2 };
int bulk(uint8_t ep, const char *data, int length);

#ifdef JOB_RESPONSE
bool video_begin(void);
bool video_end(void);
void report_marker(int64_t request, bool ok);
typedef struct {
    int64_t request, out, status_out, hv_first, hv_end, hs_first, hs_end;
    int frames;
    bool match;
} Observation;
extern int64_t completed_us;
int64_t now_us(void);
int receive(const Printer *p, int64_t until, const uint8_t **data);
void report(Observation o, const char *stop);
#endif
