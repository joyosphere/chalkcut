typedef int nvs_handle_t;
#define ESP_ERR_NVS_NOT_FOUND 1
int nvs_get_str(nvs_handle_t, const char *, char *, size_t *);
int nvs_set_str(nvs_handle_t, const char *, const char *);
int nvs_commit(nvs_handle_t);
