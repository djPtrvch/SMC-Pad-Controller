#!/bin/sh
# Builds and runs the firmware engine's host tests; writes tests/vectors/vectors.json.
set -e
cd "$(dirname "$0")/../.."
mkdir -p build tests/vectors
g++ -std=c++17 -Wall -Wextra -Werror -O1 -fsanitize=address,undefined \
    tests/host/test_engine.cpp firmware/JamboPad/jp_config.cpp firmware/JamboPad/jp_engine.cpp \
    -o build/test_engine
build/test_engine tests/vectors/vectors.json
g++ -std=c++17 -Wall -Wextra -Werror -O1 -fsanitize=address,undefined \
    -DJAMBO_FACTORY_005 -Ifirmware/factory005 -Ifirmware/JamboPad \
    tests/host/test_factory_bluetooth.cpp firmware/JamboPad/jp_config.cpp firmware/JamboPad/jp_engine.cpp \
    firmware/factory005/jp_board.cpp \
    -o build/test_factory_bluetooth
build/test_factory_bluetooth
