# Example hardware synth editor (see ../README.md). Not part of SuperTracker's build: nothing in the
# repository builds or installs this. JUCE 9.0.3 is not included: pass -DJUCE_DIR=/path/to/JUCE to use
# your own checkout, otherwise CMake downloads it. A built binary contains JUCE and falls under JUCE's
# licence (AGPLv3 or commercial).
cmake_minimum_required(VERSION 3.22)
project(SummitEditor VERSION 0.5.0 LANGUAGES C CXX)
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
juce_add_plugin(SummitEditor
 COMPANY_NAME "Studio Tools" BUNDLE_ID "studio.tools.summit-editor"
 PLUGIN_MANUFACTURER_CODE Stdt PLUGIN_CODE Sume
 PRODUCT_NAME "Summit Editor" FORMATS VST3 Standalone
 IS_SYNTH TRUE NEEDS_MIDI_INPUT TRUE NEEDS_MIDI_OUTPUT FALSE
 EDITOR_WANTS_KEYBOARD_FOCUS TRUE COPY_PLUGIN_AFTER_BUILD FALSE
 VST3_CATEGORIES Instrument Tools
 MICROPHONE_PERMISSION_ENABLED FALSE)
target_sources(SummitEditor PRIVATE Source/Protocol.cpp Source/PluginProcessor.cpp Source/PluginEditor.cpp)
target_compile_definitions(SummitEditor PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0 JUCE_MODAL_LOOPS_PERMITTED=1)
target_link_libraries(SummitEditor PRIVATE juce::juce_audio_utils PUBLIC juce::juce_recommended_config_flags)
add_executable(ProtocolTests Tests/ProtocolTests.cpp Source/Protocol.cpp)
target_include_directories(ProtocolTests PRIVATE Source)
target_compile_options(ProtocolTests PRIVATE -UNDEBUG)
enable_testing()
add_test(NAME protocol COMMAND ProtocolTests "${CMAKE_CURRENT_SOURCE_DIR}/Tests/synthetic-single.syx")

juce_add_console_app(EditorSimulation PRODUCT_NAME "Editor Simulation")
target_sources(EditorSimulation PRIVATE Tests/Simulation.cpp)
target_link_libraries(EditorSimulation PRIVATE SummitEditor)
get_target_property(JUCE_MODULE_INCLUDES juce::juce_audio_utils INTERFACE_INCLUDE_DIRECTORIES)
target_include_directories(EditorSimulation PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME simulation COMMAND EditorSimulation "${CMAKE_CURRENT_SOURCE_DIR}/Tests/synthetic-single.syx")
juce_add_console_app(ExportStates PRODUCT_NAME "Export Hardware States")
target_sources(ExportStates PRIVATE ../tools/ExportStates.cpp ../Minilogue-XD-Editor/Source/Protocol.cpp ../Circuit-Mono-Station-Editor/Source/Protocol.cpp)
target_link_libraries(ExportStates PRIVATE SummitEditor)
target_include_directories(ExportStates PRIVATE ${JUCE_MODULE_INCLUDES})
juce_add_console_app(EditorPreview PRODUCT_NAME "Editor Preview")
target_sources(EditorPreview PRIVATE Tests/Preview.cpp)
target_link_libraries(EditorPreview PRIVATE SummitEditor)
target_include_directories(EditorPreview PRIVATE Source ${JUCE_MODULE_INCLUDES})

target_include_directories(SummitEditor PUBLIC "${JUCE_MODULES_DIR}/juce_audio_processors_headless/format_types/VST3_SDK")

juce_add_console_app(BaselineTests PRODUCT_NAME "Baseline Tests")
target_sources(BaselineTests PRIVATE Tests/Baseline.cpp)
target_link_libraries(BaselineTests PRIVATE SummitEditor)
target_include_directories(BaselineTests PRIVATE Source ${JUCE_MODULE_INCLUDES})

juce_add_console_app(MultiTests PRODUCT_NAME "Multi Tests")
target_sources(MultiTests PRIVATE Tests/Multi.cpp)
target_link_libraries(MultiTests PRIVATE SummitEditor)
target_include_directories(MultiTests PRIVATE Source ${JUCE_MODULE_INCLUDES})

# Host MIDI wakes an instance that neither its editor nor project state activated (no real ports used).
juce_add_console_app(HostActivationTests PRODUCT_NAME "Host Activation Tests")
target_sources(HostActivationTests PRIVATE Tests/HostActivation.cpp)
target_link_libraries(HostActivationTests PRIVATE SummitEditor)
target_include_directories(HostActivationTests PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME host_activation COMMAND HostActivationTests)

# A row's parameter change leaves before the row's note-on (private virtual destination only; nothing is
# transmitted to other MIDI clients).
juce_add_console_app(TimingTests PRODUCT_NAME "Timing Tests")
target_sources(TimingTests PRIVATE Tests/Timing.cpp)
target_link_libraries(TimingTests PRIVATE SummitEditor)
target_include_directories(TimingTests PRIVATE Source ${JUCE_MODULE_INCLUDES})
add_test(NAME timing COMMAND TimingTests "${CMAKE_CURRENT_SOURCE_DIR}/Tests/synthetic-single.syx")
