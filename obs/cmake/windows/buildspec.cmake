# OBS 33 x64. Only the SDK headers and FFmpeg import libraries are needed.
include_guard(GLOBAL)
include(FetchContent)

if(NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Use the Windows x64 MSVC toolchain or clang-cl")
endif()

function(fetch_sdk name dependency url)
  string(JSON version GET "${buildspec}" dependencies "${dependency}" version)
  string(JSON base GET "${buildspec}" dependencies "${dependency}" baseUrl)
  string(JSON hash GET "${buildspec}" dependencies "${dependency}" hashes windows-x64)
  string(REPLACE "VERSION" "${version}" file "${url}")
  # Skip configuring OBS itself. Its frontend requires Qt and a full application build.
  FetchContent_Declare(${name} URL "${base}/${file}" URL_HASH "SHA256=${hash}"
                       TLS_VERIFY ON DOWNLOAD_EXTRACT_TIMESTAMP TRUE SOURCE_SUBDIR headers-only)
  FetchContent_MakeAvailable(${name})
  set(${name}_SOURCE_DIR "${${name}_SOURCE_DIR}" PARENT_SCOPE)
endfunction()

fetch_sdk(obs_sdk obs-studio "VERSION.zip")
fetch_sdk(obs_deps prebuilt "VERSION/windows-deps-VERSION-x64.zip")
list(PREPEND CMAKE_PREFIX_PATH "${obs_deps_SOURCE_DIR}")

set(OBS_RELEASE_CANDIDATE 0)
set(OBS_BETA 0)
configure_file("${obs_sdk_SOURCE_DIR}/libobs/obsconfig.h.in" obsconfig.h)

# The OBS Windows distribution ships DLLs without import libraries. Declare
# only the public C exports used by this plugin, then link to the host's DLLs.
foreach(lib IN ITEMS obs obs-frontend-api w32-pthreads)
  set(def "${CMAKE_CURRENT_LIST_DIR}/${lib}.def")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${def}")
  execute_process(COMMAND "${CMAKE_LINKER}" /lib /nologo /machine:x64 "/def:${def}"
                          "/out:${CMAKE_CURRENT_BINARY_DIR}/${lib}.lib"
                  COMMAND_ERROR_IS_FATAL ANY)
endforeach()

add_library(OBS::libobs INTERFACE IMPORTED)
target_include_directories(OBS::libobs SYSTEM INTERFACE
  "${obs_sdk_SOURCE_DIR}/libobs" "${obs_sdk_SOURCE_DIR}/deps/w32-pthreads"
  "${obs_deps_SOURCE_DIR}/include" "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(OBS::libobs INTERFACE
  "${CMAKE_CURRENT_BINARY_DIR}/obs.lib" "${CMAKE_CURRENT_BINARY_DIR}/w32-pthreads.lib")

add_library(OBS::obs-frontend-api INTERFACE IMPORTED)
target_include_directories(OBS::obs-frontend-api SYSTEM INTERFACE "${obs_sdk_SOURCE_DIR}/frontend/api")
target_link_libraries(OBS::obs-frontend-api INTERFACE "${CMAKE_CURRENT_BINARY_DIR}/obs-frontend-api.lib")
