/* Standalone Linux test. Build with uploader.cpp and library-upload.cpp,
 * -Isrc and pkg-config --cflags --libs libobs Qt6Core libcurl.
 * OBS capture, HTTP and secure storage are replaced; receipts use real files. */
#include "replay.hpp"
#include "plugin-support.h"
#include "library-http.hpp"
#include "library-credential.hpp"
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QThread>
#include <cassert>

#ifdef NDEBUG
#error Run this test with assertions enabled
#endif

static QString root;
static LibrarySettings account;
static std::string secret;
static int starts, queries, chunks, completes, reviews, successes, checks;
static bool approve, expired, multipart;
static QString destination = "https://app.invalid/api/library/obs/upload/clip1";
static const QString editor = "https://app.invalid/apps/?edit=clip1";

obs_module_t *obs_current_module()
{
	return nullptr;
}
char *obs_module_get_config_path(obs_module_t *, const char *file)
{
	return bstrdup(QDir(root).filePath(file).toUtf8().constData());
}
void obs_log(int, const char *, ...) {}
void record_upload_success(const std::string &id, const std::string &url)
{
	assert(id == "account1" && url == editor.toStdString());
	++successes;
}
void notify_user(const std::string &) {}
void unpaired(const std::string &)
{
	std::abort();
}
LibrarySettings get_library_settings()
{
	return account;
}
bool mux_clip_to_mp4(const Clip &, std::vector<uint8_t> &bytes, std::string &)
{
	bytes = {'a', 'b', 'c', 'd', 'e'};
	return true;
}
void library_review(const LibraryUpload &details, const std::string &email, const std::string &path,
		    std::function<void(LibraryUpload)> done)
{
	assert(email == account.email && QFile::exists(QString::fromStdString(path)));
	assert(!details.made_for_kids);
	++reviews;
	if (approve)
		done({"Reviewed", "Approved description", true});
}
namespace library_credential {
bool store(const std::string &, const std::string &url)
{
	secret = url;
	return true;
}
std::string read(const std::string &)
{
	return secret;
}
void remove(const std::string &)
{
	secret.clear();
}
} // namespace library_credential

namespace library_http {
std::string Reply::diagnostic() const
{
	return "fixture";
}
void send(QObject *, Request, std::function<void(const Reply &)>) {}
Reply perform(const Request &request, const std::atomic<bool> &)
{
	Reply reply;
	reply.status = 200;
	assert(request.url.host() == "app.invalid" && request.url.scheme() == "https");
	assert(request.headers.contains("Authorization: Bearer device-secret"));
	if (request.url.path() == "/api/library/obs/upload/start") {
		++starts;
		assert(qstrcmp(request.method, "POST") == 0);
		const auto data = QJsonDocument::fromJson(request.body).object();
		assert(data.size() == 6 && data.value("category") == "game" &&
		       data.value("recordedAt") == "1970-01-01T00:00:00Z" && data.value("size").toInteger() == 5);
		assert(data.value("madeForKids").isBool());
		assert(data.value("madeForKids").toBool() == (account.review_before_upload || account.made_for_kids));
		assert(data.value("title") == (account.review_before_upload ? "Reviewed" : "game"));
		assert(data.value("description") == (account.review_before_upload ? "Approved description" : ""));
		reply.json = {{"sessionUrl", destination}, {"clipId", "clip1"}};
	} else if (request.url.path() == "/api/library/obs/upload/complete") {
		assert(qstrcmp(request.method, "POST") == 0 && request.body == R"({"clipId":"clip1"})");
		if (++completes == 1)
			reply.status = 503;
		else
			reply.json = {{"url", editor}};
	} else if (request.url.path() == "/api/library/obs/upload/status") {
		++checks;
		assert(qstrcmp(request.method, "GET") == 0 && request.url.query() == "clipId=clip1");
		reply.json = {{"status", "ready"}, {"url", editor}};
	} else {
		assert(qstrcmp(request.method, "PUT") == 0 && request.url.toString() == destination);
		assert(request.headers.contains("Content-Type: video/mp4"));
		if (multipart) {
			if (request.body.isEmpty()) {
				assert(request.headers.contains("Content-Range: bytes */8388609"));
				reply.status = 308;
			} else if (request.body.size() == 8388608) {
				assert(request.headers.contains("Content-Range: bytes 0-8388607/8388609"));
				reply.status = 308;
				reply.range = "bytes=0-8388607";
			} else {
				assert(request.body == "x" &&
				       request.headers.contains("Content-Range: bytes 8388608-8388608/8388609"));
				reply.json = {{"id", "different-clip"}};
			}
		} else if (request.body.isEmpty()) {
			assert(request.url.toString().toStdString() == secret);
			++queries;
			assert(request.headers.contains("Content-Range: bytes */5"));
			reply.status = expired ? 410 : 308;
			reply.range = "bytes=0-1";
		} else if (++chunks == 1) {
			assert(request.body == "abcde" && request.headers.contains("Content-Range: bytes 0-4/5"));
			request.progress(2);
			reply.code = CURLE_RECV_ERROR;
		} else {
			assert(request.body == "cde" && request.headers.contains("Content-Range: bytes 2-4/5"));
			reply.json = {{"id", "clip1"}};
		}
	}
	return reply;
}
} // namespace library_http

static void capture()
{
	assert(uploader_reserve());
	auto *clip = new Clip;
	clip->name = "game.mp4";
	clip->game = "game";
	clip->library = account;
	clip->audio_index = 0;
	clip->save_dir = root.toStdString();
	uploader_enqueue(clip);
}

static void until(std::function<bool()> ready)
{
	for (int i = 0; i < 1000; ++i) {
		QCoreApplication::processEvents();
		if (ready())
			return;
		QThread::msleep(2);
	}
	std::abort();
}

int main(int argc, char **argv)
{
	QCoreApplication app(argc, argv);
	QTemporaryDir dir;
	assert(dir.isValid());
	root = dir.path();
	account.account_id = "account1";
	account.email = "one@example.invalid";
	account.title_template = "{game}";
	account.app_url = "https://app.invalid";
	account.upload_token = "device-secret";
	assert(account.connected() && !account.can_upload() && !account.made_for_kids);
	uploader_start();
	capture();
	uploader_stop();
	assert(starts == 0 && QFile::exists(root + "/Replay game.mp4"));
	account.upload_consent = "first";
	account.review_before_upload = true;
	uploader_start();
	capture();
	until([] { return reviews == 1; });
	uploader_stop();
	assert(starts == 0 && QDir(root + "/uploads").entryList({"*.json"}, QDir::Files).isEmpty());
	approve = true;
	uploader_start();
	capture();
	auto waiting = [] {
		auto rows = upload_status();
		return rows.size() == 1 && rows[0].state == UploadState::Waiting;
	};
	auto failed = [] {
		auto rows = upload_status();
		return rows.size() == 1 && rows[0].state == UploadState::Failed;
	};
	until(waiting);
	auto item = upload_status().front();
	assert(item.sent == 2 && item.title == "Reviewed" && item.made_for_kids);
	uploader_stop();
	QFile receipt(root + "/uploads/" + item.id + ".json");
	assert(receipt.open(QIODevice::ReadOnly));
	auto bytes = receipt.readAll();
	assert(!bytes.contains("device-secret") && !bytes.contains(destination.toUtf8()));
	receipt.close();
	auto old = QJsonDocument::fromJson(bytes).object();
	assert(old.value("destination") == "youtube-unlisted" && old.value("madeForKids").toBool());
	assert(old.value("consent") == "first");
	old.insert("started", false);
	old.insert("clip", "");
	auto missing = old;
	missing.remove("madeForKids");
	QFile incomplete(root + "/uploads/becec15f-7ff1-41a6-8c7c-04d97e3b9520.json");
	assert(incomplete.open(QIODevice::WriteOnly) && incomplete.write(QJsonDocument(missing).toJson()) > 0);
	incomplete.close();
	old.insert("destination", "library");
	QFile private_job(root + "/uploads/e798bccf-b22d-42fe-b9b7-8235686b3fa7.json");
	assert(private_job.open(QIODevice::WriteOnly) && private_job.write(QJsonDocument(old).toJson()) > 0);
	private_job.close();
	old.remove("destination");
	QFile legacy(root + "/uploads/45ce9052-f821-448f-9b61-6728bf85fc30.json");
	assert(legacy.open(QIODevice::WriteOnly) && legacy.write(QJsonDocument(old).toJson()) > 0);
	legacy.close();
	account.account_id = "account2";
	uploader_start();
	assert(upload_status().empty());
	uploader_stop();
	assert(queries == 0);
	account.account_id = "account1";
	account.app_url = "https://other.invalid";
	uploader_start();
	assert(upload_status().empty());
	uploader_stop();
	account.app_url = "https://app.invalid";
	account.upload_consent = "second";
	QFile file(item.path);
	assert(file.open(QIODevice::WriteOnly) && file.write("abcdf") == 5);
	file.close();
	uploader_start();
	assert(upload_status().size() == 1 && upload_status().front().state == UploadState::Paused);
	assert(upload_status().front().made_for_kids && starts == 1 && queries == 0);
	control_upload(item.id, UploadState::Queued);
	until(failed);
	assert(queries == 0);
	assert(file.open(QIODevice::WriteOnly) && file.write("abcde") == 5);
	file.close();
	auto retry = [&] {
		control_upload(item.id, UploadState::Queued);
	};
	expired = true;
	retry();
	until(failed);
	assert(queries == 1 && starts == 1);
	control_upload(item.id, UploadState::Paused);
	uploader_stop();
	expired = false;
	uploader_start();
	assert(upload_status().front().state == UploadState::Paused);
	retry();
	until(waiting);
	uploader_stop();
	assert(queries == 2 && chunks == 2 && completes == 1);
	secret.clear();
	uploader_start();
	until([] { return upload_status().empty(); });
	uploader_stop();
	assert(!receipt.exists() && legacy.exists() && file.exists() && starts == 1 && chunks == 2 && completes == 1 &&
	       reviews == 2);
	assert(private_job.exists() && incomplete.exists());
	assert(checks == 1 && successes == 1);

	account.review_before_upload = false;
	starts = chunks = queries = 0;
	uploader_start();
	capture();
	until(waiting);
	item = upload_status().front();
	uploader_stop();
	const auto saved = secret;
	secret.clear();
	uploader_start();
	until(failed);
	uploader_stop();
	assert(starts == 1 && queries == 0 && chunks == 1);
	secret = saved;
	uploader_start();
	retry();
	until([] { return upload_status().empty(); });
	uploader_stop();
	assert(starts == 1 && queries == 1 && chunks == 2 && completes == 2 && secret.empty());
	assert(successes == 2 && checks == 1);
	assert(QFile::exists(item.path));

	account.made_for_kids = true;
	chunks = 0;
	uploader_start();
	capture();
	until(waiting);
	item = upload_status().front();
	assert(item.made_for_kids);
	account.upload_consent = "third";
	uploader_account_changed();
	assert(upload_status().front().state == UploadState::Paused);
	control_upload(item.id, UploadState::Removing);
	until([] { return upload_status().empty(); });
	uploader_stop();
	assert(secret.empty() && QFile::exists(item.path));

	account.made_for_kids = false;
	Clip clip;
	clip.library = account;
	clip.game = "game";
	std::string url, error;
	LibrarySession resumed;
	resumed.url = destination.toStdString();
	resumed.clip_id = "clip1";
	multipart = true;
	assert(!library_upload(clip, {}, std::vector<uint8_t>(8388609, 'x'), resumed, url, error, false, nullptr));
	assert(!resumed.uploaded && completes == 2 && error == "Better Clips did not confirm this clip.");
	multipart = false;
	for (const char *bad :
	     {"https://other.invalid/api/library/obs/upload/clip1", "https://app.invalid/other",
	      "https://app.invalid/api/library/upload/clip1", "https://www.googleapis.com/upload/youtube/v3/videos",
	      "https://app.invalid/api/library/obs/upload/clip2",
	      "https://app.invalid/api/library/obs/upload/clip1?x"}) {
		destination = bad;
		LibrarySession fresh;
		assert(!library_upload(clip, {"game", ""}, {1, 2, 3, 4, 5}, fresh, url, error, false, nullptr));
		assert(fresh.permanent_failure && url.empty());
		assert(!library_upload(clip, {}, {1, 2, 3, 4, 5}, fresh, url, error, false, nullptr));
		assert(fresh.permanent_failure && url.empty());
	}
	assert(chunks == 1 && queries == 1 && completes == 2);
}
