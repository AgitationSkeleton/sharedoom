# ShareDoom web build of the Crispy Doom engine (Emscripten only).
#
#   emcmake cmake -S engine/web -B build/engine -G Ninja -DCMAKE_BUILD_TYPE=Release
#   cmake --build build/engine
#
# Output: sharedoom.js + sharedoom.wasm (ES module factory `createShareDoom`).
# The shell (src/engine/) creates a fresh instance for every game start, so the
# engine never has to be re-entrant.

cmake_minimum_required(VERSION 3.13)
project(ShareDoomEngine VERSION 7.2.0 LANGUAGES C)

if(NOT DEFINED EMSCRIPTEN)
    message(FATAL_ERROR "engine/web is the Emscripten build; configure it with emcmake")
endif()

set(CMAKE_C_STANDARD 99)
set(ENGINE "${CMAKE_CURRENT_SOURCE_DIR}/..")

# config.h (what autotools/CMake would generate for Crispy)
set(PACKAGE_NAME "Crispy Doom")
set(PACKAGE_TARNAME "crispy-doom")
set(PACKAGE_VERSION "${PROJECT_VERSION}")
set(PACKAGE_STRING "Crispy Doom ${PROJECT_VERSION}")
set(PROGRAM_PREFIX "crispy-")
configure_file("${CMAKE_CURRENT_SOURCE_DIR}/config.h.in" "${CMAKE_CURRENT_BINARY_DIR}/config.h")

file(GLOB COMMON_SRC   "${ENGINE}/src/*.c")
file(GLOB DOOM_SRC     "${ENGINE}/src/doom/*.c")
file(GLOB OPL_SRC      "${ENGINE}/opl/*.c")
file(GLOB PCSOUND_SRC  "${ENGINE}/pcsound/*.c")
file(GLOB TXT_SRC      "${ENGINE}/textscreen/*.c")

# d_dedicated.c and z_native.c belong to the standalone server, not the game.
list(FILTER COMMON_SRC EXCLUDE REGEX "/(d_dedicated|z_native)\\.c$")

add_executable(sharedoom ${COMMON_SRC} ${DOOM_SRC} ${OPL_SRC} ${PCSOUND_SRC} ${TXT_SRC}
    "${CMAKE_CURRENT_SOURCE_DIR}/sd_web.c" "${CMAKE_CURRENT_SOURCE_DIR}/sd_music.c")
set_target_properties(sharedoom PROPERTIES SUFFIX ".js")

target_include_directories(sharedoom PRIVATE
    "${CMAKE_CURRENT_BINARY_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}"
    "${ENGINE}/src" "${ENGINE}/src/doom"
    "${ENGINE}/opl" "${ENGINE}/pcsound" "${ENGINE}/textscreen")

target_compile_definitions(sharedoom PRIVATE HAVE_CONFIG_H DISABLE_SDL2NET=1 SHAREDOOM=1)
target_compile_options(sharedoom PRIVATE
    "-sUSE_SDL=2" "-sUSE_SDL_MIXER=2"
    -Wno-unused-but-set-variable -Wno-unknown-warning-option)

set(SD_LINK
    "-sUSE_SDL=2" "-sUSE_SDL_MIXER=2"
    "-sMODULARIZE=1" "-sEXPORT_ES6=1" "-sEXPORT_NAME=createShareDoom"
    "-sENVIRONMENT=web"
    "-sINVOKE_RUN=0" "-sEXIT_RUNTIME=0"
    "-sALLOW_MEMORY_GROWTH=1" "-sINITIAL_MEMORY=64MB" "-sSTACK_SIZE=1MB"
    "-sFORCE_FILESYSTEM=1"
    "-sEXPORTED_RUNTIME_METHODS=['FS','ENV','callMain','ccall','UTF8ToString','HEAP32','HEAPU8']"
    "-sEXPORTED_FUNCTIONS=['_main','_sharedoom_set_paused','_sharedoom_stop']"
    "-lidbfs.js")
if(CMAKE_BUILD_TYPE STREQUAL "Debug")
    list(APPEND SD_LINK "-sASSERTIONS=2" "-gsource-map")
else()
    list(APPEND SD_LINK "-sASSERTIONS=0")
endif()
target_link_options(sharedoom PRIVATE ${SD_LINK})
