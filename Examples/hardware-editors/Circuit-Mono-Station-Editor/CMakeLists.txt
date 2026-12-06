# Example hardware synth editor (see ../README.md). Not part of SuperTracker's build: nothing in the
# repository builds or installs this. JUCE 9.0.3 is not included: pass -DJUCE_DIR=/path/to/JUCE to use
# your own checkout, otherwise CMake downloads it. A built binary contains JUCE and falls under JUCE's
# licence (AGPLv3 or commercial).
cmake_minimum_required(VERSION 3.22)
project(CircuitMonoStationEditor VERSION 0.3.2 LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "")
if(JUCE_DIR)
  add_subdirectory("${JUCE_DIR}" "${CMAKE_BINARY_DIR}/JUCE")
elseif(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/JUCE/CMakeLists.txt")
  add_subdirectory(JUCE "${CMAKE_BINARY_DIR}/JUCE")
else()
  include(FetchContent)
  FetchContent_Declare(JUCE GIT_REPOSITORY https://github.com/juce-framework/JUCE.git GIT_TAG 9.0.3 GIT_SHALLOW TRUE)
  FetchContent_MakeAvailable(JUCE)
endif()
juce_add_plugin(CircuitMonoStationEditor
 COMPANY_NAME "Studio Tools" BUNDLE_ID "studio.tools.circuit-mono-station-editor"
 PLUGIN_MANUFACTURER_CODE Stdt PLUGIN_CODE Cmse
 PRODUCT_NAME "Circuit Mono Station Editor" FORMATS VST3 Standalone
 IS_SYNTH TRUE NEEDS_MIDI_INPUT TRUE NEEDS_MIDI_OUTPUT FALSE
 EDITOR_WANTS_KEYBOARD_FOCUS TRUE COPY_PLUGIN_AFTER_BUILD FALSE
 VST3_CATEGORIES Instrument Tools
 MICROPHONE_PERMISSION_ENABLED FALSE)
target_sources(CircuitMonoStationEditor PRIVATE Source/Protocol.cpp Source/PluginProcessor.cpp Source/PluginEditor.cpp)
target_compile_definitions(CircuitMonoStationEditor PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0 JUCE_MODAL_LOOPS_PERMITTED=1)
target_link_libraries(CircuitMonoStationEditor PRIVATE juce::juce_audio_utils PUBLIC juce::juce_recommended_config_flags)
add_executable(ProtocolTests Tests/ProtocolTests.cpp Source/Protocol.cpp)
target_include_directories(ProtocolTests PRIVATE Source)
target_compile_options(ProtocolTests PRIVATE -UNDEBUG)
enable_testing()
add_test(NAME protocol COMMAND ProtocolTests)
juce_add_console_app(EditorIntegration PRODUCT_NAME "Editor Integration")
target_sources(EditorIntegration PRIVATE Tests/Integration.cpp)
target_link_libraries(EditorIntegration PRIVATE CircuitMonoStationEditor)
target_include_directories(EditorIntegration PRIVATE Source)
get_target_property(JUCE_MODULE_INCLUDES juce::juce_audio_utils INTERFACE_INCLUDE_DIRECTORIES)
target_include_directories(EditorIntegration PRIVATE ${JUCE_MODULE_INCLUDES})
juce_add_console_app(EditorSimulation PRODUCT_NAME "Editor Simulation")
target_sources(EditorSimulation PRIVATE Tests/Simulation.cpp)
target_link_libraries(EditorSimulation PRIVATE CircuitMonoStationEditor)
target_include_directories(EditorSimulation PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME editor_simulation COMMAND EditorSimulation)
# Offline UI capture. Never activates the processor or opens MIDI ports.
juce_add_console_app(EditorPreview PRODUCT_NAME "Editor Preview")
target_sources(EditorPreview PRIVATE Tools/RenderPreview.cpp)
target_link_libraries(EditorPreview PRIVATE CircuitMonoStationEditor)
target_include_directories(EditorPreview PRIVATE Source ${JUCE_MODULE_INCLUDES})

target_include_directories(CircuitMonoStationEditor PUBLIC "${JUCE_MODULES_DIR}/juce_audio_processors_headless/format_types/VST3_SDK")

juce_add_console_app(BaselineTests PRODUCT_NAME "Baseline Tests")
target_sources(BaselineTests PRIVATE Tests/Baseline.cpp)
target_link_libraries(BaselineTests PRIVATE CircuitMonoStationEditor)
target_include_directories(BaselineTests PRIVATE Source ${JUCE_MODULE_INCLUDES})

# Host MIDI wakes an instance that neither its editor nor project state activated (no real ports used).
juce_add_console_app(HostActivationTests PRODUCT_NAME "Host Activation Tests")
target_sources(HostActivationTests PRIVATE Tests/HostActivation.cpp)
target_link_libraries(HostActivationTests PRIVATE CircuitMonoStationEditor)
target_include_directories(HostActivationTests PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME host_activation COMMAND HostActivationTests)

# Edits that arrive before any patch was read are held, the edit buffer is requested and they are applied
# (private virtual destination only; nothing is transmitted to other MIDI clients).
juce_add_console_app(HeldEditTests PRODUCT_NAME "Held Edit Tests")
target_sources(HeldEditTests PRIVATE Tests/HeldEdits.cpp)
target_link_libraries(HeldEditTests PRIVATE CircuitMonoStationEditor)
target_include_directories(HeldEditTests PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME held_edits COMMAND HeldEditTests)

# A row's parameter change leaves before the row's note-on (private virtual destination only; nothing is
# transmitted to other MIDI clients).
juce_add_console_app(TimingTests PRODUCT_NAME "Timing Tests")
target_sources(TimingTests PRIVATE Tests/Timing.cpp)
target_link_libraries(TimingTests PRIVATE CircuitMonoStationEditor)
target_include_directories(TimingTests PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME timing COMMAND TimingTests)
