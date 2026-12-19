// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <QString>
#include <atomic>

namespace fight {

struct Clips {
	QString replay;
	QString recording;
	QString directory;
	bool removeOriginals = false;
	bool sharedEncoder = false;
};

struct MergeResult {
	QString output;
	QString error;
};

// Runs on a worker, never on the OBS frontend thread.
MergeResult merge(const Clips &clips, const std::atomic_bool &cancelled);

} // namespace fight
