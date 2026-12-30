#include "trial.h"
#include <string.h>

bool zd421(const uint8_t *product) {
    const uint8_t model[] = {'Z',0,'D',0,'4',0,'2',0,'1',0};
    for (size_t i = 2; product && i + sizeof model <= product[0]; i += 2)
        if (!memcmp(product + i, model, sizeof model)) return true;
    return false;
}

bool select_printer(Printer *p, const uint8_t *d, size_t size) {
    bool match = false;
    for (; size >= 2 && d[0] >= 2 && d[0] <= size; size -= d[0], d += d[0]) {
        if (d[1] == 4) {
            match = d[0] >= 9 && !d[3] && d[4] == 2 && d[5] == 7 && d[6] == 1 && d[7] == 2;
            if (match) *p = (Printer){.interface = d[2]};
        }
        if (match && d[1] == 5 && d[0] >= 7 && d[3] == 2 && (d[2] & 15) && !(d[2] & 0x70)) {
            if (d[2] & 0x80) {
                int mps = d[4] | (d[5] << 8);
                if (mps != 8 && mps != 16 && mps != 32 && mps != 64) return false;
                p->in_mps = mps;
                p->in = d[2];
            } else p->out = d[2];
            if (p->in && p->out) return true;
        }
    }
    return false;
}

// Observe the three ~HS frames only, without logging their contents or inferring print success.
bool hs_framed(const uint8_t *data, size_t length) {
    size_t i = 0;
    for (int line = 0; line < 3; ++line) {
        if (i == length || data[i++] != 2) return false;
        size_t start = i;
        while (i < length && data[i] >= 32 && data[i] < 127) ++i;
        if (i == start || length - i < 3 || memcmp(data + i, "\003\r\n", 3)) return false;
        i += 3;
    }
    return i == length;
}

#ifdef JOB_RESPONSE
static const char *observe(const Printer *p, Observation *o) {
    const int64_t until = o->status_out + 3000000;
    uint8_t line[256];
    int used = 0, remaining = sizeof line;
    while (remaining) {
        const uint8_t *data;
        int n = receive(p, until, &data);
        if (n < 0) return "usb";
        if (!n || completed_us >= until) return used ? "partial" : "window";
        if (n > remaining) return "limit";
        remaining -= n;
        for (int i = 0; i < n; ++i) {
            if (!used) {
                if (data[i] == 2) {
                    if (o->frames == 3) return "duplicate";
                    if (!o->frames) o->hs_first = completed_us;
                } else if (data[i] == 'J') {
                    if (o->hv_end) return "duplicate";
                    o->hv_first = completed_us;
                } else return "malformed";
            }
            line[used++] = data[i];
            if (data[i] != '\n') continue;
            if (line[0] == 2) {
                if (used < 5 || memcmp(line + used - 3, "\003\r\n", 3)) return "malformed";
                for (int j = 1; j < used - 3; ++j)
                    if (line[j] < 32 || line[j] >= 127) return "malformed";
                if (++o->frames == 3) o->hs_end = completed_us;
            } else {
                if (used != 43 || memcmp(line, "JOB[", 4) || memcmp(line + 40, "]\r\n", 3)) return "malformed";
                o->hv_end = completed_us;
                if (memcmp(line + 4, JOB, 36)) return "mismatch";
                o->match = true;
            }
            used = 0;
        }
    }
    return "limit";
}
#endif

Result button(Printer *p, bool pressed, nvs_handle_t store, const char *id) {
    bool trigger = pressed && p->armed;
    p->armed = !pressed;
    if (!trigger) return IDLE;
    if (strcmp(id, JOB)) return NOT_SENT;
#ifdef JOB_RESPONSE
    Observation o = {.request = now_us()};
#endif
    size_t size;
    if (nvs_get_str(store, ATTEMPT, NULL, &size) != ESP_ERR_NVS_NOT_FOUND) return UNKNOWN;
    if (nvs_set_str(store, ATTEMPT, id) || nvs_commit(store)) return NOT_SENT;
#ifdef JOB_RESPONSE
    if (!video_begin()) {
        report_marker(o.request, false);
        return NOT_SENT;
    }
#endif
    Result result = UNKNOWN;
    static const char zpl[] = LABEL;
    const int length = sizeof zpl - 1;
    for (int offset = 0; offset < length; offset += 256) {
        int count = length - offset < 256 ? length - offset : 256;
        int written = bulk(p->out, zpl + offset, count);
        if (written != count) {
            if (offset == 0 && written == REJECTED) result = NOT_SENT;
            goto finish;
        }
    }
#ifdef JOB_RESPONSE
    o.out = completed_us;
    const char *stop = "usb";
    if (bulk(p->out, "~HS", 3) == 3) {
        o.status_out = completed_us;
        stop = observe(p, &o);
    }
    report(o, stop);
#else
    if (bulk(p->out, "~HS", 3) == 3) bulk(p->in, NULL, 256);
#endif
finish:
#ifdef JOB_RESPONSE
    report_marker(o.request, video_end());
#endif
    return result;
}
