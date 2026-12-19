// SPDX-License-Identifier: GPL-2.0-or-later
#include "gamelogs.hpp"
#include "plugin-main.h"

#include <util/bmem.h>
#include <QFileInfo>
#include <QProcess>
#include <unistd.h>

struct log_monitor {
	fight::GameLogs logs;
};

char *default_game_logs(void)
{
	return bstrdup(qUtf8Printable(fight::defaultLogDirectory()));
}

struct log_monitor *open_game_logs(const char *directory)
{
	auto *monitor = new log_monitor;
	monitor->logs.setDirectory(QString::fromUtf8(directory));
	return monitor;
}

bool poll_game_logs(struct log_monitor *monitor, int *recent)
{
	const bool combat = monitor->logs.poll();
	*recent = monitor->logs.available() ? monitor->logs.recentCount() : -1;
	return combat;
}

void close_game_logs(struct log_monitor *monitor)
{
	delete monitor;
}

int eve_clients_active(void)
{
	QString command = "/usr/bin/pgrep";
	QStringList args = {"-x",           "-i",
			    "-u",           QString::number(getuid()),
			    "-r",           "D,R,S,T,t,I",
			    "exefile[.]exe"};
	if (QFileInfo::exists("/.flatpak-info")) {
		args.prepend(command);
		args.prepend("--host");
		command = "/usr/bin/flatpak-spawn";
	}
	QProcess clients;
	clients.setStandardOutputFile(QProcess::nullDevice());
	clients.start(command, args);
	if (!clients.waitForFinished(2000) ||
	    clients.exitStatus() != QProcess::NormalExit)
		return -1;
	return clients.exitCode() == 0 ? 1 : (clients.exitCode() == 1 ? 0 : -1);
}
