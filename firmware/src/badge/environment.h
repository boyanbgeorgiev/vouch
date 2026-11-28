// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

#include "bmp180_math.h"

void environment_start();
bool environment_latest(EnvironmentReading &reading);
