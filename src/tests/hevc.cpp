/* Feed a single Annex B Main 10 keyframe from FFmpeg to the public muxer. */
#include "replay.hpp"
#include <cassert>
#include <iostream>
#include <iterator>
#include <string_view>

int main()
{
	std::vector<uint8_t> frame(std::istreambuf_iterator<char>(std::cin), {});
	Clip clip;
	clip.video.codec = "hevc";
	clip.video.width = 128;
	clip.video.height = 96;
	auto &packet = clip.packets.emplace_back();
	packet.type = OBS_ENCODER_VIDEO;
	packet.keyframe = true;
	packet.timebase_num = 1;
	packet.timebase_den = 25;
	packet.data = frame.data();
	packet.size = frame.size();
	std::vector<uint8_t> mp4;
	std::string error;
	bool ok = mux_clip_to_mp4(clip, mp4, error);
	clip.packets.clear(); /* frame owns the bytes, not OBS */
	assert(ok);
	std::string_view file(reinterpret_cast<const char *>(mp4.data()), mp4.size());
	auto box = file.find("hvcC");
	assert(box != file.npos);
	/* HEVCDecoderConfigurationRecord: 4:2:0, 10 bits per component. */
	assert((file.at(box + 20) & 3) == 1);
	assert((file.at(box + 21) & 7) == 2);
	assert((file.at(box + 22) & 7) == 2);
}
