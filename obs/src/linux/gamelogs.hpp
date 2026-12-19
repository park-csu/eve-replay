// SPDX-License-Identifier: GPL-2.0-or-later
#pragma once

#include <QElapsedTimer>
#include <QHash>
#include <QSet>
#include <QString>

namespace fight {

QString defaultLogDirectory();

class GameLogs {
public:
	GameLogs() = default;
	~GameLogs();
	Q_DISABLE_COPY(GameLogs)

	void setDirectory(const QString &path);
	bool poll();
	bool available() const { return attached; }
	int recentCount() const;

private:
	struct Cursor {
		quint64 device = 0;
		quint64 inode = 0;
		qint64 position = 0;
		qint64 modified = 0;
		QByteArray tail;
		QByteArray anchor;
	};

	void detach();
	bool scan(bool baseline);
	bool update(const QByteArray &name, bool baseline);

	QByteArray directory;
	QHash<QByteArray, Cursor> files;
	QSet<QByteArray> pending;
	qint64 watchingSince = 0;
	QElapsedTimer sinceScan;
	int events = -1;
	bool attached = false;
};

} // namespace fight
