enum { ESP_LOG_NONE };
void esp_log_level_set(const char *tag, int level);
int esp_log_level_get(const char *tag);
void record(const char *tag, const char *format, ...);
#define ESP_LOGE record
#define ESP_LOGW record
#define ESP_LOGI record
#define ESP_LOGD record
#define ESP_LOGV record
