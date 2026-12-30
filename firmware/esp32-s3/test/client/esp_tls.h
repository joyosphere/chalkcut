#pragma once
#include <stdbool.h>
#include <sys/types.h>
typedef struct {
    const unsigned char *cacert_buf;
    unsigned cacert_bytes;
    int timeout_ms;
    bool skip_common_name, is_plain_tcp;
    const char *common_name;
} esp_tls_cfg_t;
typedef int esp_tls_t;
esp_tls_t *esp_tls_init(void);
int esp_tls_conn_new_sync(const char *, int, int, const esp_tls_cfg_t *, esp_tls_t *);
ssize_t esp_tls_conn_write(esp_tls_t *, const void *, size_t);
ssize_t esp_tls_conn_read(esp_tls_t *, void *, size_t);
int esp_tls_conn_destroy(esp_tls_t *);
