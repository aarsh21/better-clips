/* Mux and save a local MP4 before relaying it to YouTube as unlisted. */

#include "replay.hpp"
#include "plugin-support.h"
#include "library-credential.hpp"

#include <util/platform.h>
#include <QFile>
#include <QDir>
#include <QJsonObject>
#include <QJsonDocument>
#include <QSaveFile>
#include <QLockFile>
#include <QCryptographicHash>
#include <QUuid>
#include <QObject>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <iterator>
#include <memory>
#include <mutex>
#include <thread>

namespace {

std::mutex mutex;
std::condition_variable wake;
std::deque<std::shared_ptr<Clip>> to_disk;
size_t reserved = 0; /* accepted presses not yet handed off by the encoder */
std::atomic<bool> stopping{false};
std::thread worker;
std::thread disk_worker;
QObject *processing = nullptr; /* UI-thread owner of review and pairing callbacks */

constexpr int RETRY_DELAYS[] = {2, 5, 15, 30, 60};

/* Each waiting clip holds its video in memory, so stop taking new ones when
 * uploads fall this far behind instead of running OBS out of memory. */
constexpr size_t DISK_SLOTS = 5;

QString text(const std::string &value)
{
	return QString::fromStdString(value);
}

/* Writes the clip as an MP4 and frees its buffered packets. */
bool build(Clip &clip, std::vector<uint8_t> &mp4)
{
	std::string error;
	auto mux_start = std::chrono::steady_clock::now();
	if (!mux_clip_to_mp4(clip, mp4, error)) {
		obs_log(LOG_ERROR, "Could not build %s: %s", clip.name.c_str(), error.c_str());
		notify_user("Better Clips: could not build the clip (" + error + ")");
		return false;
	}
	auto mux_ms =
		std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - mux_start)
			.count();
	obs_log(LOG_INFO, "Built %s in memory: %zu bytes, %zu packets, %lld ms", clip.name.c_str(), mp4.size(),
		clip.packets.size(), (long long)mux_ms);

	/* The MP4 has everything now; free the buffered packets. */
	for (encoder_packet &pkt : clip.packets)
		obs_encoder_packet_release(&pkt);
	std::vector<encoder_packet>().swap(clip.packets);
	return true;
}

/* Writes the MP4 into OBS's recording folder, named like OBS's own replays
 * ("Replay 2026-11-24 14-35-07_Valorant.mp4") and never over another file.
 * Returns the path, or an empty string if it couldn't. */
std::string write_file(const std::string &dir, std::string file, const std::vector<uint8_t> &mp4)
{
	if (dir.empty())
		return {};

	for (char &c : file)
		if (c == '/')
			c = ' ';
	if (file.size() > 4 && file.compare(file.size() - 4, 4, ".mp4") == 0)
		file.resize(file.size() - 4);
	const std::string base = dir + "/Replay " + file;

	os_mkdirs(dir.c_str());
	for (int n = 1;; n++) {
		const auto path = base + (n == 1 ? "" : "-" + std::to_string(n)) + ".mp4";
		QFile f(QString::fromStdString(path));
		if (!f.open(QIODevice::WriteOnly | QIODevice::NewOnly)) {
			if (f.exists())
				continue;
			return {};
		}
		const auto size = static_cast<qint64>(mp4.size());
		if (f.write(reinterpret_cast<const char *>(mp4.data()), size) == size && f.flush()) {
			f.close();
			if (f.error() == QFileDevice::NoError)
				return path;
		}
		f.remove();
		return {};
	}
}

/* Keeps a clip that couldn't be uploaded, and says where it went. */
std::string save_to_disk(const Clip &clip, const std::vector<uint8_t> &mp4)
{
	auto path = write_file(clip.save_dir, clip.name, mp4);
	if (path.empty()) {
		if (char *dir = obs_module_config_path("recovered-clips")) {
			path = write_file(dir, clip.name, mp4);
			bfree(dir);
		}
	}
	return path;
}

void keep_on_disk(const Clip &clip, const std::vector<uint8_t> &mp4, const std::string &why,
		  const char *log_reason = nullptr)
{
	if (!log_reason)
		log_reason = why.c_str();
	std::string path = save_to_disk(clip, mp4);
	if (path.empty()) {
		obs_log(LOG_ERROR, "%s: %s, and it couldn't be saved to the recording folder", clip.name.c_str(),
			log_reason);
		notify_user("Better Clips: " + why + ", and it couldn't be saved to disk. Clip lost.");
		return;
	}
	obs_log(LOG_INFO, "%s: %s, saved to %s", clip.name.c_str(), log_reason, path.c_str());
	notify_user("Better Clips: " + why + ". Saved it to " + path);
}

QString receipt_dir()
{
	char *dir = obs_module_config_path("uploads");
	auto path = QString::fromUtf8(dir);
	bfree(dir);
	return path;
}

QString digest(const std::vector<uint8_t> &bytes)
{
	auto data = QByteArray::fromRawData(reinterpret_cast<const char *>(bytes.data()),
					    static_cast<qsizetype>(bytes.size()));
	return QString::fromLatin1(QCryptographicHash::hash(data, QCryptographicHash::Sha256).toHex());
}

/* Only approved clips have a receipt. The upload worker owns session and
 * retries; mutex protects status, queue membership and the pause flag. */
struct Delivery {
	UploadStatus status;
	QJsonObject metadata;
	std::string consent; // Guarded by mutex. Only explicit Resume can change this.
	QString receipt;
	std::unique_ptr<QLockFile> lock;
	LibrarySession session;
	std::atomic<bool> interrupt{false};
	bool started = false;
	size_t attempts = 0;
	std::chrono::steady_clock::time_point retry_at;

	std::string key() const { return "upload-" + status.id.toStdString(); }

	// A separate marker lets Pause survive a concurrent session checkpoint.
	bool pause() const
	{
		QSaveFile marker(receipt + ".pause");
		if (marker.open(QIODevice::WriteOnly) && marker.commit())
			return true;
		notify_user("Better Clips: cannot save pause. Check folder permissions.");
		return false;
	}

	bool matches(const LibrarySettings &account) const
	{
		return account.can_upload() && metadata.value("accountId") == text(account.account_id) &&
		       metadata.value("app") == text(account.app_url);
	}

	bool save()
	{
		auto data = metadata;
		data.insert("started", started);
		data.insert("clip", text(session.clip_id));
		data.insert("uploaded", session.uploaded);
		QSaveFile out(receipt);
		const auto bytes = QJsonDocument(data).toJson(QJsonDocument::Compact);
		return out.open(QIODevice::WriteOnly) && out.setPermissions(QFile::ReadOwner | QFile::WriteOwner) &&
		       out.write(bytes) == bytes.size() && out.commit();
	}

	bool checkpoint()
	{
		// Commit the no-new-session marker before any PUT, even without a keyring.
		if (!started) {
			started = true;
			if (!save()) {
				started = false;
				return false;
			}
			if (!library_credential::store(key(), session.url))
				notify_user(
					"Better Clips: secure storage unavailable. Keep OBS open until this upload finishes.");
		}
		return !session.uploaded || save();
	}
};

std::vector<std::shared_ptr<Delivery>> jobs;

void add_job(const QString &path, QJsonObject data = {})
{
	auto job = std::make_shared<Delivery>();
	job->receipt = path;
	job->lock = std::make_unique<QLockFile>(path + ".lock");
	job->lock->setStaleLockTime(0);
	if (!job->lock->tryLock()) {
		if (!data.isEmpty())
			notify_user("Better Clips: cannot queue upload. Local copy: " +
				    data.value("path").toString().toStdString());
		return;
	}
	const bool restoring = data.isEmpty();
	if (restoring) {
		QFile in(path);
		if (!in.open(QIODevice::ReadOnly))
			return;
		data = QJsonDocument::fromJson(in.readAll()).object();
		// Never reinterpret private storage jobs or old channel uploads as unlisted uploads.
		if (data.value("destination") != obs_destination || data.value("accountId").toString().isEmpty() ||
		    data.value("consent").toString().isEmpty() || !data.value("madeForKids").isBool() ||
		    !data.value("started").isBool() || !data.value("uploaded").isBool() ||
		    data.value("sha256").toString().size() != 64 || data.value("bytes").toInteger() <= 0 ||
		    !QDir::isAbsolutePath(data.value("path").toString()))
			return;
		job->started = data.take("started").toBool();
		job->session.clip_id = data.take("clip").toString().toStdString();
		job->session.uploaded = data.take("uploaded").toBool();
		if (job->started == job->session.clip_id.empty() || (!job->started && job->session.uploaded))
			return;
	}
	job->metadata = data;
	job->consent = data.value("consent").toString().toStdString();
	auto &status = job->status;
	status.id = QFileInfo(path).completeBaseName();
	status.title = data.value("title").toString();
	status.path = data.value("path").toString();
	status.total = data.value("bytes").toInteger();
	status.made_for_kids = data.value("madeForKids").toBool();
	if (!restoring && !job->save()) {
		notify_user("Better Clips: cannot save upload queue. Local copy: " + status.path.toStdString());
		return;
	}
	// Re-pairing or changing upload defaults requires explicit Resume.
	std::lock_guard guard(mutex);
	const auto current = get_library_settings();
	if (QFile::exists(path + ".pause") || !job->matches(current) || job->consent != current.upload_consent)
		status.state = UploadState::Paused;
	jobs.push_back(job);
	wake.notify_all();
}

void prepare(Clip &clip)
{
	std::vector<uint8_t> mp4;
	if (!build(clip, mp4))
		return;
	if (clip.audio_index < 0) {
		keep_on_disk(clip, mp4, "the selected audio track is not in the Replay Buffer");
		return;
	}
	const auto path = save_to_disk(clip, mp4);
	if (path.empty()) {
		notify_user("Better Clips: could not save the clip. Check disk space and permissions.");
		return;
	}
	const auto &account = clip.library;
	const auto dir = receipt_dir();
	if (dir.isEmpty() || !QDir().mkpath(dir) || !account.can_upload()) {
		notify_user("Better Clips: cannot queue upload. Local copy: " + path);
		return;
	}
	QJsonObject data{{"path", QFileInfo(text(path)).absoluteFilePath()},
			 {"sha256", digest(mp4)},
			 {"bytes", static_cast<qint64>(mp4.size())},
			 {"destination", obs_destination},
			 {"consent", text(account.upload_consent)},
			 {"accountId", text(account.account_id)},
			 {"app", text(account.app_url)},
			 {"game", text(clip.game)},
			 {"recorded", static_cast<qint64>(clip.recorded_at)}};
	auto approve = [data, dir](LibraryUpload edits) mutable {
		data.insert("title", text(edits.title));
		data.insert("description", text(edits.description));
		data.insert("madeForKids", edits.made_for_kids);
		add_job(QDir(dir).filePath(QUuid::createUuid().toString(QUuid::WithoutBraces) + ".json"), data);
	};
	LibraryUpload details{library_title(account.title_template, clip.game, clip.recorded_at), account.description,
			      account.made_for_kids};
	if (!account.review_before_upload) {
		approve(details);
		return;
	}
	notify_user("Better Clips: review the upload in OBS. A copy is kept at " + path);
	QMetaObject::invokeMethod(
		processing,
		[details, email = account.email, path, approve] { library_review(details, email, path, approve); },
		Qt::QueuedConnection);
}

bool deliver(Delivery &job, std::string &error)
{
	const auto &data = job.metadata;
	auto &session = job.session;
	session.permanent_failure = true;
	if (job.started && !session.uploaded && session.url.empty()) {
		session.url = library_credential::read(job.key());
		if (session.url.empty()) {
			error = "Unlock secure storage and retry. No new upload started.";
			return false;
		}
	}
	std::vector<uint8_t> mp4;
	if (!session.uploaded) {
		QFile in(job.status.path);
		if (in.open(QIODevice::ReadOnly) && in.size() == job.status.total) {
			mp4.resize(static_cast<size_t>(in.size()));
			if (in.read(reinterpret_cast<char *>(mp4.data()), job.status.total) != job.status.total)
				mp4.clear();
		}
		if (mp4.empty() || digest(mp4) != data.value("sha256").toString()) {
			error = "Local copy missing or changed. Restore the original file and retry.";
			return false;
		}
	}
	Clip clip;
	clip.library = get_library_settings();
	if (!job.matches(clip.library) || data.value("consent") != text(clip.library.upload_consent)) {
		error = "Check your Better Clips account and upload settings, then retry.";
		return false;
	}
	clip.game = data.value("game").toString().toStdString();
	clip.recorded_at = static_cast<time_t>(data.value("recorded").toInteger());
	LibraryUpload details{job.status.title.toStdString(), data.value("description").toString().toStdString(),
			      job.status.made_for_kids};
	session.checkpoint = [&job] {
		return job.checkpoint();
	};
	session.progress = [&job](qint64 sent) {
		std::lock_guard guard(mutex);
		job.status.sent = sent;
	};
	std::string editor;
	if (!library_upload(clip, details, mp4, session, editor, error, job.interrupt, processing))
		return false;
	obs_log(LOG_INFO, "Uploaded %s (%lld bytes)", QFileInfo(job.status.path).fileName().toUtf8().constData(),
		static_cast<long long>(job.status.total));
	record_upload_success(clip.library.account_id, editor);
	notify_user("Better Clips: uploaded to YouTube. Check visibility in YouTube Studio. Local copy: " +
		    job.status.path.toStdString());
	return true;
}

void run_uploads()
{
	using Clock = std::chrono::steady_clock;
	std::unique_lock guard(mutex);
	while (!stopping) {
		auto next = Clock::time_point::max();
		std::shared_ptr<Delivery> job;
		for (const auto &candidate : jobs) {
			const auto state = candidate->status.state;
			if (state == UploadState::Queued || state == UploadState::Removing ||
			    (state == UploadState::Waiting && candidate->retry_at <= Clock::now())) {
				job = candidate;
				break;
			}
			if (state == UploadState::Waiting)
				next = std::min(next, candidate->retry_at);
		}
		if (!job) {
			if (next == Clock::time_point::max())
				wake.wait(guard);
			else
				wake.wait_until(guard, next);
			continue;
		}
		auto &status = job->status;
		bool done = false;
		std::string error;
		if (status.state != UploadState::Removing) {
			// Only this worker can update a receipt, after any interrupted transfer ends.
			const auto previous = job->metadata.value("consent");
			if (previous != text(job->consent)) {
				job->metadata.insert("consent", text(job->consent));
				if (!job->save()) {
					job->metadata.insert("consent", previous);
					status.state = UploadState::Failed;
					status.message = "Could not save upload approval. Check folder permissions.";
					continue;
				}
			}
			status.state = UploadState::Uploading;
			status.message.clear();
			job->interrupt = false;
			guard.unlock();
			done = deliver(*job, error);
			guard.lock();
		}
		if (done || status.state == UploadState::Removing) {
			if (!QFile::remove(job->receipt) && QFile::exists(job->receipt)) {
				status.state = UploadState::Failed;
				status.message = "Could not clear queue entry. Check folder permissions.";
				continue;
			}
			jobs.erase(std::find(jobs.begin(), jobs.end(), job));
			guard.unlock();
			QFile::remove(job->receipt + ".pause");
			if (job->started)
				library_credential::remove(job->key());
			guard.lock();
		} else if (!job->interrupt && !stopping) {
			status.message = text(error);
			if (job->session.permanent_failure || job->attempts >= std::size(RETRY_DELAYS)) {
				status.state = UploadState::Failed;
				job->pause();
			} else {
				status.state = UploadState::Waiting;
				job->retry_at = Clock::now() + std::chrono::seconds(RETRY_DELAYS[job->attempts++]);
			}
		}
	}
}

} // namespace

std::vector<UploadStatus> upload_status()
{
	const auto account = get_library_settings();
	std::lock_guard guard(mutex);
	std::vector<UploadStatus> result;
	for (const auto &job : jobs) {
		if (!job->matches(account))
			continue;
		auto status = job->status;
		if (status.state == UploadState::Waiting) {
			const auto delay = std::chrono::ceil<std::chrono::seconds>(job->retry_at -
										   std::chrono::steady_clock::now());
			status.message = QString("Retrying in %1 s · %2")
						 .arg(std::max<qint64>(0, delay.count()))
						 .arg(status.message);
		}
		result.push_back(status);
	}
	return result;
}

void control_upload(const QString &id, UploadState action)
{
	const auto account = get_library_settings();
	std::lock_guard guard(mutex);
	for (auto &job : jobs) {
		if (job->status.id != id || !job->matches(account) || job->status.state == UploadState::Removing)
			continue;
		const auto marker = job->receipt + ".pause";
		if (action == UploadState::Paused || action == UploadState::Removing) {
			if (!job->pause())
				return;
			job->interrupt = true;
		} else if (action == UploadState::Queued && job->status.state != UploadState::Uploading) {
			if (QFile::exists(marker) && !QFile::remove(marker))
				return;
			job->consent = account.upload_consent;
			job->attempts = 0;
		} else
			return;
		job->status.state = action;
		job->status.message.clear();
		wake.notify_all();
		return;
	}
}

void uploader_account_changed()
{
	const auto account = get_library_settings();
	std::lock_guard guard(mutex);
	for (auto &job : jobs) {
		if ((!job->matches(account) || job->consent != account.upload_consent) &&
		    job->status.state != UploadState::Removing && job->status.state != UploadState::Paused) {
			job->interrupt = true;
			job->status.state = UploadState::Paused;
			job->pause();
		}
	}
}

void uploader_start()
{
	processing = new QObject;
	stopping = false;
	const auto dir = receipt_dir();
	if (!dir.isEmpty()) {
		for (const auto &file :
		     QDir(dir).entryInfoList({"*.json"}, QDir::Files | QDir::NoSymLinks, QDir::Time | QDir::Reversed))
			if (!QUuid(file.completeBaseName()).isNull())
				add_job(file.absoluteFilePath());
	}
	worker = std::thread(run_uploads);
	disk_worker = std::thread([] {
		std::unique_lock guard(mutex);
		for (;;) {
			wake.wait(guard, [] { return stopping || !to_disk.empty(); });
			if (to_disk.empty())
				return;
			auto clip = std::move(to_disk.front());
			to_disk.pop_front();
			guard.unlock();
			prepare(*clip);
			guard.lock();
		}
	});
}

void uploader_stop()
{
	{
		std::lock_guard guard(mutex);
		stopping = true;
		for (auto &job : jobs)
			job->interrupt = true;
	}
	wake.notify_all();
	worker.join();
	disk_worker.join();
	jobs.clear();
	delete processing;
	processing = nullptr;
}

void uploader_enqueue(Clip *clip)
{
	obs_log(LOG_INFO, "Saved replay %s from memory (%zu packets)", clip->name.c_str(), clip->packets.size());
	std::lock_guard guard(mutex);
	--reserved;
	to_disk.emplace_back(clip);
	wake.notify_all();
}

bool uploader_reserve()
{
	std::lock_guard guard(mutex);
	if (stopping || to_disk.size() + reserved >= DISK_SLOTS)
		return false;
	++reserved;
	return true;
}

void uploader_cancel_reservation()
{
	std::lock_guard guard(mutex);
	--reserved;
}
