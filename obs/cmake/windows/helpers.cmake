include_guard(GLOBAL)
include(helpers_common)

function(set_target_properties_plugin target)
  set_target_properties(${target} ${ARGN})
  target_link_libraries(${target} PRIVATE plugin-support)
  target_link_options(${target} PRIVATE "/PDBALTPATH:${target}.pdb")
  string(TIMESTAMP CURRENT_YEAR "%Y")
  configure_file(cmake/windows/resources/resource.rc.in "${CMAKE_CURRENT_BINARY_DIR}/${target}.rc")
  target_sources(${target} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/${target}.rc")
  # OBS 33 uses a DLL next to data/ under ProgramData/obs-studio/plugins.
  install(TARGETS ${target} DESTINATION "${target}")
  install(DIRECTORY data/ DESTINATION "${target}/data")
endfunction()
