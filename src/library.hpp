#pragma once

#include <ctime>
#include <functional>
#include <string>

inline constexpr char obs_destination[] = "youtube-unlisted";
inline constexpr char visibility_notice[] = "Unlisted on YouTube. Anyone with the link can watch.";

struct LibrarySettings {
	bool start_replay_buffer = true;
	std::string app_url, upload_token, account_id, email;
	std::string upload_consent; /* Non-secret ID for the settings approved after pairing. */
	bool made_for_kids = false;
	std::string title_template = "{game} - {date} {time}";
	std::string description;
	bool review_before_upload = false;
	int audio_track = 1; /* 1-based OBS audio track */
	bool previously_paired = false;
	bool connected() const { return !app_url.empty() && !upload_token.empty() && !account_id.empty(); }
	bool can_upload() const { return connected() && !upload_consent.empty(); }
};

LibrarySettings get_library_settings();
void set_library_settings(const LibrarySettings &settings);

/* The browser signs in on the hosted app. Only the OBS pairing code comes
 * back to the loopback listener. done runs on the UI thread. */
void library_connect_async(const std::string &app_url, std::function<void(bool ok, const std::string &error)> done);
void cancel_library_sign_in();
inline constexpr char reconnect_notice[] =
	"Better Clips: this OBS is no longer paired. Open Tools → Better Clips Settings to reconnect.";
void check_library_pairing();
void unpaired(const std::string &token);
void library_disconnect(std::function<void(bool ok)> done);
void stop_library_pairing();

std::string library_title(const std::string &title_template, const std::string &game, time_t when);

struct LibraryUpload {
	std::string title, description;
	bool made_for_kids = false;
};

/* UI thread. The MP4 already exists on disk; approval schedules delivery. */
void start_library_reviews();
void stop_library_reviews();
void library_review(const LibraryUpload &upload, const std::string &email, const std::string &path,
		    std::function<void(LibraryUpload)> approved);
