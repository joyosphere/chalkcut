idf_build_get_property(app PROJECT_NAME)
if(app STREQUAL "chalkcut_e2l")
    idf_component_register(SRCS "video.c" PRIV_REQUIRES esp_driver_rmt esp_timer)
    return()
endif()

if(app STREQUAL "chalkcut_e2v")
    set(marker_src "video.c")
    set(marker_driver esp_driver_rmt)
endif()
idf_component_register(SRCS "main.c" "trial.c" "station_token.c" "station_attempt.c"
    "station_dispatch.c" "station_client.c" ${marker_src}
    PRIV_REQUIRES usb nvs_flash esp-tls http_parser esp_driver_gpio esp_timer ${marker_driver})
if(app STREQUAL "chalkcut_e2v")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE JOB_RESPONSE)
endif()

set(generator "${PROJECT_DIR}/label.mjs")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    "${generator}" "${PROJECT_DIR}/../../apps/checkin/server/src/render-trial-label-zpl.ts")
execute_process(COMMAND node "${generator}" "${TRIAL_MM}" "${CMAKE_BINARY_DIR}/label.h"
                        "${app}" "${PAPER_REFILL}" "${PAPER_REFILL_NEXT}"
                RESULT_VARIABLE generated)
if(NOT generated STREQUAL "0")
    message(FATAL_ERROR "Cannot generate trial label. Use Node 26 and -D TRIAL_MM=72 or 76.")
endif()
target_include_directories(${COMPONENT_LIB} PRIVATE "${CMAKE_BINARY_DIR}")
