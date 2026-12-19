/*
Better Clips for OBS
Copyright (C) 2026

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 2 of the License, or
(at your option) any later version.
*/

/* The "Better Clips" dock: a Save button, the replay length and the result
 * of the last save, next to OBS's own Controls. */

#include "replay.hpp"

#include <obs-frontend-api.h>

#include <QApplication>
#include <QDesktopServices>
#include <QFileInfo>
#include <QProgressBar>
#include <QUrl>
#include <QTime>
#include <QDockWidget>
#include <QHBoxLayout>
#include <QLabel>
#include <QMainWindow>
#include <QPointer>
#include <QPushButton>
#include <QScrollArea>
#include <QSignalBlocker>
#include <QSpinBox>
#include <QTimer>
#include <QVBoxLayout>

namespace {

QString last_success;
QUrl last_editor;
std::string last_account;

const char *dock_id()
{
	return plugin_disabled() ? "BetterClipsRecoveryDock" : "ReplayR2Dock";
}

class UploadRow : public QWidget {
	QLabel *title = new QLabel;
	QLabel *summary = new QLabel;
	QLabel *reason = new QLabel;
	QProgressBar *progress = new QProgressBar;
	QPushButton *action = new QPushButton;
	QPushButton *remove = new QPushButton("Remove");
	UploadState next = UploadState::Paused;

public:
	explicit UploadRow(const UploadStatus &item)
	{
		title->setTextFormat(Qt::PlainText);
		title->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
		title->setToolTip(item.title + "\n" + item.path);
		auto font = title->font();
		font.setBold(true);
		title->setFont(font);
		summary->setTextFormat(Qt::PlainText);
		summary->setWordWrap(true);
		reason->setTextFormat(Qt::PlainText);
		reason->setWordWrap(true);
		reason->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
		progress->setAccessibleName("Upload progress");
		progress->setTextVisible(false);
		progress->setFixedHeight(6);
		progress->setStyleSheet(
			"QProgressBar { background: palette(mid); border: none; border-radius: 3px; } QProgressBar::chunk { background: palette(highlight); border-radius: 3px; }");
		auto *folder = new QPushButton("Folder");
		folder->setToolTip(item.path);
		folder->setAccessibleName("Open clip folder");
		connect(folder, &QPushButton::clicked, this, [path = item.path] {
			QDesktopServices::openUrl(QUrl::fromLocalFile(QFileInfo(path).absolutePath()));
		});
		remove->setToolTip("Remove from the upload queue. Keep the local MP4.");
		connect(remove, &QPushButton::clicked, this,
			[id = item.id] { control_upload(id, UploadState::Removing); });
		connect(action, &QPushButton::clicked, this, [this, id = item.id] { control_upload(id, next); });
		auto *buttons = new QHBoxLayout;
		buttons->setSpacing(4);
		// OBS adds 16 px on each side of a button. Share the viewport instead.
		for (auto *button : {action, folder, remove}) {
			button->setStyleSheet("QPushButton { padding: 2px 3px; }");
			button->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Fixed);
			buttons->addWidget(button, button == action ? 6 : button == folder ? 4 : 5);
		}
		auto *layout = new QVBoxLayout(this);
		layout->setContentsMargins(0, 1, 0, 3);
		layout->setSpacing(2);
		layout->addWidget(title);
		layout->addWidget(progress);
		layout->addWidget(summary);
		layout->addLayout(buttons);
		layout->addWidget(reason);
	}

	void refresh(const UploadStatus &item)
	{
		title->setText(title->fontMetrics().elidedText(item.title, Qt::ElideRight, title->width()));
		const bool active = item.state == UploadState::Uploading;
		const bool paused = item.state == UploadState::Paused;
		const bool retry = item.state == UploadState::Failed || item.state == UploadState::Waiting;
		next = paused || retry ? UploadState::Queued : UploadState::Paused;
		action->setText(paused ? "Resume" : retry ? "Retry now" : "Pause");
		remove->setVisible(paused || item.state == UploadState::Failed);
		const int percent =
			static_cast<int>(100.0 * static_cast<double>(item.sent) / static_cast<double>(item.total));
		progress->setVisible(active || item.sent > 0);
		progress->setValue(percent);
		const auto size = QLocale().formattedDataSize(item.total, 1, QLocale::DataSizeSIFormat);
		const QString audience = item.made_for_kids ? "Made for kids" : "Not made for kids";
		summary->setText(paused           ? "Paused · " + audience
				 : retry          ? audience
				 : !active        ? "Queued · " + size
				 : percent == 100 ? "Finishing YouTube upload…"
						  : QString("Uploading · %1% of %2").arg(percent).arg(size));
		// Keep the controls above errors that can wrap to several lines.
		reason->setVisible(retry);
		reason->setText(item.message);
	}
};

class SaveDock : public QWidget {
public:
	SaveDock()
	{
		if (plugin_disabled()) {
			setMinimumWidth(250);
			auto *notice = new QLabel(plugin_startup_notice());
			notice->setTextFormat(Qt::PlainText);
			notice->setTextInteractionFlags(Qt::TextSelectableByMouse);
			notice->setWordWrap(true);
			notice->setToolTip(plugin_startup_notice());
			auto *details = new QPushButton("Recovery instructions");
			connect(details, &QPushButton::clicked, this, show_settings_dialog);
			auto *layout = new QVBoxLayout(this);
			layout->addWidget(details);
			layout->addWidget(notice);
			layout->addStretch();
			return;
		}
		save = new QPushButton();
		save->setMinimumHeight(34);
		QFont bold = save->font();
		bold.setBold(true);
		save->setFont(bold);
		save->setStyleSheet(
			"QPushButton { background: palette(highlight); color: palette(highlighted-text); border: 2px solid transparent; border-radius: 5px; padding: 3px 8px; }"
			"QPushButton:hover, QPushButton:focus { border-color: palette(highlighted-text); }"
			"QPushButton:pressed { background: palette(mid); color: palette(text); }");
		connect(save, &QPushButton::clicked, this, [this]() { on_click(); });

		length = new QSpinBox();
		length->setRange(5, 21600);
		length->setSuffix(" s");
		length->setKeyboardTracking(false); /* apply on Enter or focus out */
		length->setToolTip("How many seconds a saved clip goes back. Same as OBS's Maximum Replay Time.");
		connect(length, &QSpinBox::valueChanged, this, [](int seconds) { set_replay_seconds(seconds); });

		auto *settings = new QPushButton("Settings");
		settings->setStyleSheet("QPushButton { padding: 3px 8px; }");
		connect(settings, &QPushButton::clicked, this, []() { show_settings_dialog(); });

		auto *row = new QHBoxLayout();
		row->addWidget(new QLabel("Length"));
		row->addWidget(length, 1);
		row->addWidget(settings);

		message = new QLabel();
		message->setWordWrap(true);
		message->setTextInteractionFlags(Qt::TextSelectableByMouse);
		message->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
		message->setText(plugin_startup_notice());
		message->setTextFormat(Qt::PlainText);
		readiness = new QLabel();
		readiness->setTextFormat(Qt::PlainText);
		readiness->setWordWrap(true);
		email = new QLabel;
		email->setTextFormat(Qt::PlainText);
		email->setFont(bold);
		email->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
		edit = new QPushButton("Edit last clip");
		connect(edit, &QPushButton::clicked, this, [] {
			if (!last_editor.isEmpty() && get_library_settings().account_id == last_account)
				QDesktopServices::openUrl(last_editor);
		});
		defaults = new QLabel;
		defaults->setWordWrap(true);
		defaults->setTextFormat(Qt::PlainText);
		auto *body = new QWidget();
		auto *details = new QVBoxLayout(body);
		details->setContentsMargins(0, 0, 0, 0);
		queue = new QVBoxLayout;
		details->addLayout(queue);
		details->addWidget(edit);
		details->addWidget(message);
		details->addWidget(readiness);
		details->addStretch();
		auto *scroll = new QScrollArea();
		scroll->setFrameShape(QFrame::NoFrame);
		scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
		scroll->setWidgetResizable(true);
		scroll->setWidget(body);

		auto *layout = new QVBoxLayout(this);
		layout->setContentsMargins(5, 4, 5, 4);
		layout->setSpacing(3);
		layout->addWidget(email);
		layout->addWidget(defaults);
		layout->addWidget(save);
		layout->addLayout(row);
		layout->addWidget(scroll, 1);

		auto *timer = new QTimer(this);
		connect(timer, &QTimer::timeout, this, [this]() { refresh(); });
		timer->start(1000);
		auto *progressTimer = new QTimer(this);
		connect(progressTimer, &QTimer::timeout, this, [this] { refresh_uploads(); });
		progressTimer->start(250);
		refresh();
	}

	void refresh()
	{
		if (plugin_disabled())
			return;
		bool host = obs_frontend_replay_buffer_active();
		bool running = replay_running();
		const auto setup = destination_setup_action();
		save->setText(!setup.isEmpty() ? setup
			      : !host          ? "Start Replay Buffer"
			      : !running       ? "Retry Better Clips Buffer"
					       : "Save Replay to YouTube");
		const auto account = get_library_settings();
		const auto destination = QString::fromStdString(account.email);
		email->setVisible(setup.isEmpty());
		email->setToolTip(destination);
		email->setText(email->fontMetrics().elidedText(destination, Qt::ElideRight, email->width()));
		defaults->setText(QString("%1\n%2 · %3")
					  .arg(visibility_notice,
					       account.made_for_kids ? "Made for kids" : "Not made for kids",
					       account.review_before_upload ? "Review first" : "Local MP4"));
		if (!setup.isEmpty() || last_account != account.account_id ||
		    last_editor.adjusted(QUrl::RemovePath | QUrl::RemoveQuery) !=
			    QUrl(QString::fromStdString(account.app_url))) {
			if (!last_success.isEmpty() && !showing_reconnect)
				message->clear();
			last_editor.clear();
			last_success.clear();
		}
		edit->setVisible(!last_editor.isEmpty());
		auto info = QString("OBS buffer: %1 · Better Clips: %2")
				    .arg(host ? "running" : "off", running ? "running" : "off");
		if (!setup.isEmpty())
			info += "\n" + setup + " in Better Clips Settings.";
		else if (!last_success.isEmpty())
			info += "\n" + last_success;
		readiness->setText(info);
		if (showing_reconnect && setup.isEmpty()) {
			message->clear();
			showing_reconnect = false;
		}
		message->setVisible(!message->text().isEmpty());
		message->setMinimumHeight(qMax(0, message->heightForWidth(message->width())));
		readiness->setMinimumHeight(readiness->heightForWidth(readiness->width()));

		int seconds = get_replay_seconds();
		if (seconds > 0 && !length->hasFocus() && length->value() != seconds) {
			QSignalBlocker block(length);
			length->setValue(seconds);
		}
		/* Picks up a length changed in OBS's Settings while running. */
		sync_replay_seconds();
	}

	void show_message(const QString &text)
	{
		showing_reconnect = text == reconnect_notice;
		QString shown = text;
		shown.remove("Better Clips: ");
		if (!shown.isEmpty())
			shown[0] = shown[0].toUpper();
		message->setText(shown);
	}

private:
	bool showing_reconnect = false;
	QPushButton *save, *edit;
	QSpinBox *length;
	QLabel *message, *readiness, *email, *defaults;
	QVBoxLayout *queue;
	QHash<QString, UploadRow *> rows;

	void refresh_uploads()
	{
		auto stale = rows;
		for (const auto &item : upload_status()) {
			if (item.state == UploadState::Removing)
				continue;
			auto *row = stale.take(item.id);
			if (!row) {
				row = new UploadRow(item);
				rows.insert(item.id, row);
				queue->addWidget(row);
			}
			row->refresh(item);
		}
		for (auto it = stale.cbegin(); it != stale.cend(); ++it) {
			rows.remove(it.key());
			delete it.value();
		}
	}

	void on_click()
	{
		if (!destination_setup_action().isEmpty()) {
			show_settings_dialog();
			return;
		}
		if (obs_frontend_replay_buffer_active()) {
			if (!replay_running())
				retry_plugin_buffer();
			else
				save_replay();
			return;
		}
		obs_output_t *output = obs_frontend_get_replay_buffer_output();
		if (!output) {
			show_message("Turn on the Replay Buffer in Settings > Output first.");
			return;
		}
		obs_output_release(output);
		obs_frontend_replay_buffer_start();
	}
};

QPointer<SaveDock> dock;

} // namespace

void create_save_dock()
{
	dock = new SaveDock();
	if (!obs_frontend_add_dock_by_id(dock_id(), "Better Clips", dock))
		delete dock;
}

void update_save_dock()
{
	if (dock)
		dock->refresh();
}

void record_upload_success(const std::string &account_id, const std::string &editor)
{
	QMetaObject::invokeMethod(
		qApp,
		[account_id, editor] {
			last_account = account_id;
			last_editor = QUrl(QString::fromStdString(editor));
			last_success = QString("Last YouTube upload at %1").arg(QTime::currentTime().toString("HH:mm"));
			update_save_dock();
		},
		Qt::QueuedConnection);
}

void place_save_dock()
{
	auto *window = static_cast<QMainWindow *>(obs_frontend_get_main_window());
	if (!window || !dock)
		return;
	auto *ours = window->findChild<QDockWidget *>(dock_id());
	auto *controls = window->findChild<QDockWidget *>("controlsDock");
	if (!ours || !controls || !controls->isVisible())
		return;
	ours->setFloating(false);
	window->splitDockWidget(controls, ours, Qt::Horizontal);
	ours->setVisible(true);
}

void show_dock_message(const QString &message)
{
	if (dock)
		dock->show_message(message);
}
