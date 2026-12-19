/* Tools > Better Clips Settings and optional review before YouTube upload. */

#include "replay.hpp"

#include <obs-frontend-api.h>

#include <QApplication>
#include <QCheckBox>
#include <QComboBox>
#include <QDesktopServices>
#include <QDialog>
#include <QDialogButtonBox>
#include <QFormLayout>
#include <QHBoxLayout>
#include <QLabel>
#include <QLineEdit>
#include <QPlainTextEdit>
#include <QPointer>
#include <QPushButton>
#include <QScreen>
#include <QScrollArea>
#include <QSet>
#include <QUrl>
#include <QVBoxLayout>
#include <QWindow>

#include <algorithm>
#include <vector>

namespace {

constexpr const char *HOSTED_APP = "https://clips.zabimaru.me";
constexpr int AUDIO_TRACKS = 6; /* OBS's audio tracks */

bool secure_url(const std::string &text)
{
	const QUrl url(QString::fromStdString(text));
	return url.isValid() && !url.host().isEmpty() && url.userInfo().isEmpty() &&
	       (url.scheme() == "https" ||
		(url.scheme() == "http" && (url.host() == "localhost" || url.host() == "127.0.0.1")));
}

/* The Better Clips app's FAQ, which opens without signing in. */
void open_faq(std::string app_url)
{
	while (!app_url.empty() && app_url.back() == '/')
		app_url.pop_back();
	if (!secure_url(app_url))
		app_url = HOSTED_APP;
	QDesktopServices::openUrl(QUrl(QString::fromStdString(app_url + "/faq")));
}

QLabel *hint_label(const QString &text = {})
{
	auto *hint = new QLabel(text);
	hint->setWordWrap(true);
	return hint;
}

QComboBox *add_audience(QFormLayout *form, bool made_for_kids)
{
	auto *audience = new QComboBox();
	audience->addItem("Yes", true);
	audience->addItem("No", false);
	audience->setCurrentIndex(audience->findData(made_for_kids));
	form->addRow("Made for kids?", audience);
	auto *help = hint_label("Choose Yes for content directed at children. "
				"<a href=\"https://support.google.com/youtube/answer/9528076\">How to choose</a>");
	help->setOpenExternalLinks(true);
	form->addRow(QString(), help);
	return audience;
}

QLabel *terms_label()
{
	auto *terms =
		hint_label("By uploading, you certify that your clips comply with the "
			   "<a href=\"https://www.youtube.com/t/terms\">YouTube Terms of Service</a>, including the "
			   "Community Guidelines. Respect others’ copyright and privacy rights.");
	terms->setOpenExternalLinks(true);
	return terms;
}

/* Lines up the labels of forms shown one above the other. */
void align_labels(std::initializer_list<QFormLayout *> forms)
{
	std::vector<QWidget *> labels;
	int width = 0;
	for (QFormLayout *form : forms)
		for (int row = 0; row < form->rowCount(); row++) {
			QLayoutItem *item = form->itemAt(row, QFormLayout::LabelRole);
			if (item && item->widget()) {
				labels.push_back(item->widget());
				width = std::max(width, item->widget()->sizeHint().width());
			}
		}
	for (QWidget *label : labels)
		label->setMinimumWidth(width);
}

/* Settings can be closed and reopened while the server is revoking access. */
class DisconnectState : public QObject {
	Q_OBJECT
public:
	bool pending = false;
	void start()
	{
		if (pending)
			return;
		pending = true;
		emit started();
		library_disconnect([this](bool ok) {
			pending = false;
			emit finished(ok);
		});
	}

signals:
	void started();
	void finished(bool ok);
};

class LibraryPage : public QWidget {
public:
	explicit LibraryPage(const LibrarySettings &settings)
	{
		app_url = new QLineEdit();
		app_url->setPlaceholderText(HOSTED_APP);

		email = new QLabel();
		email->setTextFormat(Qt::PlainText);
		email->setTextInteractionFlags(Qt::TextSelectableByMouse);
		email->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
		sign_in = new QPushButton();
		cancel_sign_in = new QPushButton("Cancel sign-in");
		connect(cancel_sign_in, &QPushButton::clicked, this, [this] {
			cancel_library_sign_in();
			show_account(get_library_settings());
			show_status("Sign-in cancelled. You can close the browser tab.");
		});
		disconnect_button = new QPushButton("Unpair this OBS");
		connect(sign_in, &QPushButton::clicked, this, [this]() { start_sign_in(); });
		static DisconnectState disconnect;
		connect(disconnect_button, &QPushButton::clicked, this, [] { disconnect.start(); });
		disconnect_button->setDisabled(disconnect.pending);
		connect(&disconnect, &DisconnectState::started, this, [this] {
			disconnect_button->setEnabled(false);
			show_status("Unpairing…");
		});
		connect(&disconnect, &DisconnectState::finished, this, [this](bool ok) {
			disconnect_button->setEnabled(true);
			const auto current = get_library_settings();
			show_account(current);
			if (!ok)
				show_status("Could not unpair this OBS. Try again.", true);
			else if (!current.connected())
				show_status(
					"This OBS is unpaired. Existing YouTube uploads and local MP4s are unchanged.");
		});
		auto *account = new QHBoxLayout();
		account->addWidget(email, 1);
		account->addWidget(sign_in);
		account->addWidget(cancel_sign_in);
		account->addWidget(disconnect_button);

		status = hint_label();
		status->setTextFormat(Qt::PlainText);
		status->setTextInteractionFlags(Qt::TextSelectableByMouse);
		status->hide();

		title_template = new QLineEdit(QString::fromStdString(settings.title_template));
		title_template->setPlaceholderText("{game} - {date} {time}");
		title_template->setToolTip(
			"{game} is the app you're playing, {date} is YYYY-MM-DD and {time} is HH:MM");
		title_preview = hint_label();
		title_preview->setWordWrap(false);
		title_preview->setTextFormat(Qt::PlainText);
		connect(title_template, &QLineEdit::textChanged, this, [this]() { update_preview(); });

		description = new QPlainTextEdit(QString::fromStdString(settings.description));
		description->setPlaceholderText("Optional");
		description->setTabChangesFocus(true);
		description->setMaximumHeight(64);

		audio_track = new QComboBox();
		for (int track = 1; track <= AUDIO_TRACKS; track++)
			audio_track->addItem(QString("Track %1").arg(track), track);
		audio_track->setCurrentIndex(std::clamp(settings.audio_track, 1, AUDIO_TRACKS) - 1);

		review = new QCheckBox("Review each clip before uploading");
		review->setChecked(settings.review_before_upload);
		review->setToolTip("Edit the title, description and audience or keep the local MP4 only.");

		form = new QFormLayout();
		form->addRow("Better Clips app", app_url);
		form->addRow("Account", account);
		form->addRow(hint_label(
			"OBS keeps a local MP4. Better Clips automatically uploads each saved replay to YouTube through the YouTube Data API unless you choose to review it first."));
		form->addRow("Visibility", hint_label(visibility_notice));

		defaults = new QFormLayout();
		audience = add_audience(defaults, settings.made_for_kids);
		defaults->addRow("Title", title_template);
		defaults->addRow(QString(), title_preview);
		defaults->addRow("Description", description);
		defaults->addRow("Audio track", audio_track);
		defaults->addRow(QString(), hint_label("Only this track is uploaded. Pick one without voice chat."));
		defaults->addRow(review);
		defaults->addRow(terms_label());

		auto *layout = new QVBoxLayout(this);
		layout->setContentsMargins(0, 0, 0, 0);
		layout->addLayout(form);
		layout->addWidget(status);
		layout->addLayout(defaults);

		show_account(settings);
		if (settings.connected() && !settings.can_upload())
			show_status("Check the audience and click Save to enable unlisted YouTube uploads.");
		update_preview();
	}

	void refresh_credentials()
	{
		if (disconnect_button->isHidden())
			return;
		const auto settings = get_library_settings();
		show_account(settings);
		if (!settings.connected())
			show_status("This OBS is no longer paired. Reconnect to upload to YouTube.", true);
	}

	~LibraryPage() override
	{
		if (!cancel_sign_in->isHidden())
			cancel_library_sign_in();
	}

	/* Pairing is saved independently of the upload defaults. */
	LibrarySettings current() const
	{
		LibrarySettings settings = get_library_settings();
		settings.title_template = title_template->text().trimmed().toStdString();
		if (settings.title_template.empty())
			settings.title_template = LibrarySettings().title_template;
		settings.description = description->toPlainText().trimmed().toStdString();
		settings.made_for_kids = audience->currentData().toBool();
		settings.review_before_upload = review->isChecked();
		settings.audio_track = audio_track->currentData().toInt();
		return settings;
	}

	/* The address the FAQ opens at: this page's Better Clips app. */
	std::string faq_app() const { return app_url->text().trimmed().toStdString(); }

	QFormLayout *form, *defaults;

private:
	QLineEdit *app_url, *title_template;
	QLabel *email, *status, *title_preview;
	QPushButton *sign_in, *disconnect_button, *cancel_sign_in;
	QComboBox *audio_track, *audience;
	QPlainTextEdit *description;
	QCheckBox *review;

	void show_account(const LibrarySettings &settings)
	{
		const bool connected = settings.connected();
		email->setText(connected ? QString::fromStdString(settings.email) : "Not connected");
		email->setToolTip(email->text());
		email->setEnabled(connected);
		if (!settings.app_url.empty())
			app_url->setText(QString::fromStdString(settings.app_url));
		else if (app_url->text().isEmpty())
			app_url->setText(HOSTED_APP);
		app_url->setReadOnly(connected);
		sign_in->setText(settings.previously_paired ? "Reconnect Better Clips" : "Sign in with Google");
		sign_in->setVisible(!connected);
		cancel_sign_in->hide();
		disconnect_button->setVisible(connected);
	}

	void show_status(const QString &text, bool error = false)
	{
		status->setText(text);
		status->setStyleSheet(error ? "font-weight: bold;" : "");
		status->setVisible(!text.isEmpty());
	}

	void update_preview()
	{
		std::string title =
			library_title(title_template->text().toStdString(), "Counter-Strike 2", time(nullptr));
		QString example = QString("For example: %1").arg(QString::fromStdString(title));
		title_preview->setText(title_preview->fontMetrics().elidedText(example, Qt::ElideRight, 400));
	}

	void start_sign_in()
	{
		const auto url = app_url->text().trimmed().toStdString();
		if (!secure_url(url)) {
			show_status("Enter your Better Clips app's address, starting with https://", true);
			return;
		}

		sign_in->setText("Retry sign-in");
		cancel_sign_in->show();
		app_url->setReadOnly(true);
		show_status("Finish signing in to Google in your browser. This updates when you're done.");

		QPointer<LibraryPage> self(this);
		library_connect_async(url, [self](bool ok, const std::string &error) {
			auto settings = get_library_settings();
			if (!self)
				return;
			self->show_account(settings);
			self->show_status(
				ok ? "Connected. Check the audience and click Save to enable unlisted YouTube uploads."
				   : QString("Couldn't sign in: %1").arg(QString::fromStdString(error)),
				!ok);
		});
	}
};

QPointer<LibraryPage> open_account;

class SettingsDialog : public QDialog {
public:
	explicit SettingsDialog(QWidget *parent) : QDialog(parent)
	{
		setWindowTitle("Better Clips Settings");
		setMinimumWidth(560);
		if (plugin_disabled()) {
			auto *notice = new QLabel(plugin_startup_notice());
			notice->setTextFormat(Qt::PlainText);
			notice->setWordWrap(true);
			notice->setTextInteractionFlags(Qt::TextSelectableByMouse);
			auto *layout = new QVBoxLayout(this);
			layout->addWidget(notice);
			auto *close = new QDialogButtonBox(QDialogButtonBox::Close);
			connect(close, &QDialogButtonBox::rejected, this, &QDialog::reject);
			layout->addWidget(close);
			return;
		}

		library_page = new LibraryPage(get_library_settings());
		open_account = library_page;

		start_replay = new QCheckBox("Start the Replay Buffer when OBS opens");
		start_replay->setChecked(get_library_settings().start_replay_buffer);

		status = new QLabel();
		status->setWordWrap(true);
		status->setTextInteractionFlags(Qt::TextSelectableByMouse);

		auto *buttons = new QDialogButtonBox(QDialogButtonBox::Save | QDialogButtonBox::Cancel);
		connect(buttons, &QDialogButtonBox::accepted, this, [this]() {
			LibrarySettings settings = library_page->current();
			settings.start_replay_buffer = start_replay->isChecked();
			if (!save_settings(settings)) {
				status->setText(
					"Settings weren't saved. Check the permissions on the Better Clips settings folder, then try again.");
				return;
			}
			uploader_account_changed();
			update_save_dock();
			accept();
		});
		connect(buttons, &QDialogButtonBox::rejected, this, &QDialog::reject);
		auto *faq = new QLabel("<a href=\"faq\">Questions? Read the FAQ</a>");
		connect(faq, &QLabel::linkActivated, this, [this]() { open_faq(library_page->faq_app()); });
		auto *bottom = new QHBoxLayout();
		bottom->addWidget(faq);
		bottom->addWidget(buttons, 1);

		auto *content = new QWidget();
		auto *fields = new QVBoxLayout(content);
		fields->setContentsMargins(0, 0, 0, 0);
		fields->setSizeConstraint(QLayout::SetMinAndMaxSize);
		fields->addWidget(library_page);
		fields->addWidget(start_replay);
		fields->addWidget(status);
		fields->addStretch();
		scroll = new QScrollArea();
		scroll->setFrameShape(QFrame::NoFrame);
		scroll->setWidgetResizable(true);
		scroll->setWidget(content);
		auto *layout = new QVBoxLayout(this);
		layout->addWidget(scroll);
		layout->addLayout(bottom);

		align_labels({library_page->form, library_page->defaults});
		status->setText(plugin_startup_notice());
	}

	void showEvent(QShowEvent *event) override
	{
		QDialog::showEvent(event);
		if (!scroll || !windowHandle())
			return;
		connect(windowHandle(), &QWindow::screenChanged, this, &SettingsDialog::watch_screen,
			Qt::UniqueConnection);
		watch_screen(screen());
	}

private:
	QScrollArea *scroll = nullptr;
	QMetaObject::Connection work_area_changed;
	void watch_screen(QScreen *screen)
	{
		disconnect(work_area_changed);
		if (screen) {
			work_area_changed =
				connect(screen, &QScreen::availableGeometryChanged, this, [this] { fit_page(); });
			fit_page();
		}
	}

	void fit_page()
	{
		const QRect area = screen()->availableGeometry();
		// Leave space for the window frame even before the window manager adds it.
		setMaximumHeight(area.height() * 9 / 10);
		const int w = std::max(minimumSizeHint().width(), 640);
		const auto margins = layout()->contentsMargins();
		const int body = scroll->widget()->heightForWidth(w - margins.left() - margins.right());
		resize(w, body + margins.top() + margins.bottom() + layout()->spacing() +
				  layout()->itemAt(1)->sizeHint().height());
		const int bottom = area.bottom() - margins.bottom();
		if (isVisible() && frameGeometry().bottom() > bottom)
			move(x(), std::max(area.top(), bottom - frameGeometry().height() + 1));
	}

	LibraryPage *library_page;
	QCheckBox *start_replay;
	QLabel *status;
};

/* Review dialogs hold metadata only. All accesses run on the UI thread. */
bool reviewing = false;
QSet<QDialog *> open_reviews;

class ReviewDialog : public QDialog {
public:
	ReviewDialog(QWidget *parent, const LibraryUpload &upload, const std::string &email) : QDialog(parent)
	{
		setWindowTitle("Upload this clip to YouTube?");
		setMinimumWidth(460);

		auto *to = new QLabel(
			QString("Better Clips · <b>%1</b>").arg(QString::fromStdString(email).toHtmlEscaped()));
		title = new QLineEdit(QString::fromStdString(upload.title));
		title->setMaxLength(100);
		description = new QPlainTextEdit(QString::fromStdString(upload.description));
		description->setPlaceholderText("Optional");
		description->setTabChangesFocus(true);
		description->setFixedHeight(72);

		auto *form = new QFormLayout();
		form->addRow("Visibility", hint_label(visibility_notice));
		audience = add_audience(form, upload.made_for_kids);
		form->addRow("Title", title);
		form->addRow("Description", description);
		form->addRow(terms_label());

		auto *buttons = new QDialogButtonBox();
		QPushButton *upload_button = buttons->addButton("Upload unlisted", QDialogButtonBox::AcceptRole);
		buttons->addButton("Keep local copy only", QDialogButtonBox::RejectRole);
		upload_button->setDefault(true);
		connect(buttons, &QDialogButtonBox::accepted, this, &QDialog::accept);
		connect(buttons, &QDialogButtonBox::rejected, this, &QDialog::reject);
		connect(title, &QLineEdit::textChanged, this,
			[upload_button](const QString &text) { upload_button->setEnabled(!text.trimmed().isEmpty()); });

		auto *layout = new QVBoxLayout(this);
		layout->addWidget(to);
		layout->addLayout(form);
		layout->addWidget(buttons);
	}

	LibraryUpload edited() const
	{
		LibraryUpload upload;
		upload.title = title->text().trimmed().toStdString();
		upload.description = description->toPlainText().trimmed().toStdString();
		upload.made_for_kids = audience->currentData().toBool();
		return upload;
	}

private:
	QLineEdit *title;
	QPlainTextEdit *description;
	QComboBox *audience;
};

} // namespace

void show_settings_dialog()
{
	if (!plugin_disabled())
		check_library_pairing();
	static QPointer<SettingsDialog> current;
	if (current) {
		current->showNormal();
		current->raise();
		current->activateWindow();
		return;
	}
	auto *parent = static_cast<QWidget *>(obs_frontend_get_main_window());
	auto *dialog = new SettingsDialog(parent);
	current = dialog;
	dialog->setAttribute(Qt::WA_DeleteOnClose);
	dialog->show();
}

void refresh_library_account()
{
	uploader_account_changed();
	update_save_dock();
	if (open_account)
		open_account->refresh_credentials();
}

void start_library_reviews()
{
	reviewing = true;
}

void stop_library_reviews()
{
	reviewing = false;
	while (!open_reviews.empty())
		delete *open_reviews.begin();
}

void library_review(const LibraryUpload &upload, const std::string &email, const std::string &path,
		    std::function<void(LibraryUpload)> approved)
{
	if (!reviewing || open_reviews.size() >= 16) {
		notify_user("Better Clips: can't open another review. Local copy: " + path);
		return;
	}
	auto *parent = static_cast<QWidget *>(obs_frontend_get_main_window());
	auto *dialog = new ReviewDialog(parent, upload, email);
	dialog->setAttribute(Qt::WA_DeleteOnClose);
	dialog->setAttribute(Qt::WA_ShowWithoutActivating);
	open_reviews.insert(dialog);
	QObject::connect(dialog, &QDialog::finished, [approved = std::move(approved), path, dialog](int result) {
		if (result == QDialog::Accepted)
			approved(dialog->edited());
		else
			notify_user("Better Clips: upload cancelled. Local copy: " + path);
	});
	QObject::connect(dialog, &QObject::destroyed, [dialog]() { open_reviews.remove(dialog); });
	dialog->show();
	QApplication::alert(dialog);
}

#include "settings-dialog.moc"
