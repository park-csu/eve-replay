// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <cstdint>

namespace fight {

// OBS confirms output changes asynchronously. Only a start that we requested
// and OBS confirmed can authorize stopping or merging a recording.
class Capture {
public:
	enum class Action { None, Start, Stop, StartFailed };

	Action tick(int64_t now, int64_t grace, bool enabled, bool combat,
		    bool busy)
	{
		if (!enabled)
			resume = false;
		if (enabled && combat) {
			lastCombat = now;
			if (state == Stopping)
				resume = true;
		}
		if (state == Idle && enabled && (combat || resume)) {
			resume = false;
			if (!busy) {
				state = Starting;
				requested = now;
				return Action::Start;
			}
		}
		if (state == Starting && now - requested >= 15000) {
			state = Idle;
			return Action::StartFailed;
		}
		if (state == Recording &&
		    (!enabled || now - lastCombat >= grace)) {
			state = Stopping;
			return Action::Stop;
		}
		return Action::None;
	}

	bool started()
	{
		if (state != Starting)
			return false;
		state = Recording;
		return true;
	}

	void stopping()
	{
		if (state == Recording)
			state = Stopping;
	}

	bool stopped()
	{
		const bool owned = state == Recording || state == Stopping;
		state = Idle;
		return owned;
	}

	bool active() const { return state != Idle; }

private:
	enum { Idle, Starting, Recording, Stopping } state = Idle;
	int64_t requested = 0;
	int64_t lastCombat = 0;
	bool resume = false;
};

} // namespace fight
