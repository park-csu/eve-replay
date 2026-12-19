cmake_minimum_required(VERSION 3.16...3.26)

include("${CMAKE_CURRENT_SOURCE_DIR}/cmake/common/bootstrap.cmake" NO_POLICY_SCOPE)

project(${_name} VERSION ${_version})

option(ENABLE_QT "Use Qt functionality" OFF)

# This plugin calls the frontend API on every platform.
set(ENABLE_FRONTEND_API ON)

include(compilerconfig)
include(defaults)
include(helpers)

add_library(${CMAKE_PROJECT_NAME} MODULE)

target_sources(${CMAKE_PROJECT_NAME} PRIVATE src/properties.c)

if(OS_LINUX)
  find_package(Qt6 6.2 REQUIRED COMPONENTS Core)
  add_library(fightrecorder-core STATIC src/linux/gamelogs.cpp src/linux/merge.cpp)
  set_target_properties(fightrecorder-core PROPERTIES POSITION_INDEPENDENT_CODE ON)
  target_include_directories(fightrecorder-core PUBLIC src/linux)
  target_link_libraries(fightrecorder-core PUBLIC Qt6::Core)
  target_sources(${CMAKE_PROJECT_NAME} PRIVATE src/linux/plugin.cpp)
  target_link_libraries(${CMAKE_PROJECT_NAME} PRIVATE fightrecorder-core)

  include(CTest)
  if(BUILD_TESTING)
    add_executable(fightrecorder-tests tests/linux.cpp)
    target_link_libraries(fightrecorder-tests PRIVATE fightrecorder-core)
    add_test(NAME fightrecorder-tests COMMAND fightrecorder-tests)
  endif()
else()
  target_sources(${CMAKE_PROJECT_NAME} PRIVATE src/plugin-main.c)
  target_link_libraries(${CMAKE_PROJECT_NAME} PRIVATE
    "${CMAKE_LIBRARY_PATH}/avformat.lib"
    "${CMAKE_LIBRARY_PATH}/avutil.lib"
    "${CMAKE_LIBRARY_PATH}/avcodec.lib")
endif()

find_package(libobs REQUIRED)
target_link_libraries(${CMAKE_PROJECT_NAME} PRIVATE OBS::libobs)

find_package(obs-frontend-api REQUIRED)
target_link_libraries(${CMAKE_PROJECT_NAME} PRIVATE OBS::obs-frontend-api)

if(ENABLE_QT)
  find_package(Qt6 COMPONENTS Widgets Core)
  target_link_libraries(${CMAKE_PROJECT_NAME} PRIVATE Qt6::Core Qt6::Widgets)
  target_compile_options(
    ${CMAKE_PROJECT_NAME} PRIVATE $<$<C_COMPILER_ID:Clang,AppleClang>:-Wno-quoted-include-in-framework-header
                                  -Wno-comma>)
  set_target_properties(
    ${CMAKE_PROJECT_NAME}
    PROPERTIES AUTOMOC ON
               AUTOUIC ON
               AUTORCC ON)
endif()

target_include_directories(${CMAKE_PROJECT_NAME} PRIVATE ${CMAKE_INCLUDE_PATH})

set_target_properties_plugin(${CMAKE_PROJECT_NAME} PROPERTIES OUTPUT_NAME ${_name})
