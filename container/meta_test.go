package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestExifTextDropsLibvipsAnnotationAndControls(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"Apple (Apple, ASCII, 6 components, 6 bytes)", "Apple"},
		{"iPhone 15 Pro (iPhone 15 Pro, ASCII, 14 components, 14 bytes)\n", "iPhone 15 Pro"},
		{"Lens (wide) (Lens (wide), ASCII, 11 components, 11 bytes)", "Lens (wide)"},
		{"Plain (no annotation)", "Plain (no annotation)"},
		{"a\x00b\x1b[31m  c", "ab[31m c"},
		{strings.Repeat("x", 80), strings.Repeat("x", infoTextRunes)},
		{"a‮b​c", "abc"},
		{"", ""},
	} {
		if got := exifText(c.in); got != c.want {
			t.Errorf("exifText(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestExposureReadsRationalsAndDropsWhatIsNotARealValue(t *testing.T) {
	for _, c := range []struct {
		in      string
		fnum    float64
		shutter string
	}{
		{"9/5", 1.8, "1.8"},
		{"1/120", 0, "1/120"},
		{"5/2", 2.5, "2.5"},
		{"2", 2, "2"},
		{"0/0", 0, ""},
		{"1/0", 0, ""},
		{"-1", 0, ""},
		{"inf", 0, ""},
		{"nan", 0, ""},
		{"", 0, ""},
		{"1/9999999", 0, ""},
		{"2000", 0, ""},
	} {
		if got := fNumber(c.in); got != c.fnum {
			t.Errorf("fNumber(%q) = %v, want %v", c.in, got, c.fnum)
		}
		if got := shutterText(c.in); got != c.shutter {
			t.Errorf("shutterText(%q) = %q, want %q", c.in, got, c.shutter)
		}
	}
	if isoSpeed("64") != 64 || isoSpeed("0") != 0 || isoSpeed("99999999") != 0 || isoSpeed("100 200") != 0 {
		t.Error("isoSpeed")
	}
	if colorModel("srgb") != "RGB" || colorModel("b-w") != "Grayscale" || colorModel("multiband") != "" {
		t.Error("colorModel")
	}
	if profileName("1") != "sRGB" || profileName("65535") != "" {
		t.Error("profileName")
	}
}

func TestVideoFactsNameTheSourceStreams(t *testing.T) {
	p := probe{Streams: []stream{
		{CodecType: "video", CodecName: "hevc", FrameRate: "30000/1001"},
		{CodecType: "audio", CodecName: "aac", Channels: 2, SampleRate: "48000"},
	}}
	want := VideoFacts{Codec: "HEVC", Fps: 29.97, Audio: "AAC, stereo, 48 kHz"}
	if got := readVideoFacts(p); got != want {
		t.Errorf("readVideoFacts = %+v, want %+v", got, want)
	}
	if got := readVideoFacts(probe{Streams: []stream{{CodecType: "video", CodecName: "xyz‮1", FrameRate: "0/0"}}}); got != (VideoFacts{Codec: "XYZ1"}) {
		t.Errorf("a stream with no rate or sound = %+v", got)
	}
	if got := audioText(stream{CodecName: "flac", Channels: 6, SampleRate: "44100"}); got != "FLAC, 6 channels, 44.1 kHz" {
		t.Errorf("audioText = %q", got)
	}
}

func TestVideoJobPublishesTheSourceStreamFacts(t *testing.T) {
	tools := newFakeTools(0)
	tools.probeIn = `{"streams":[{"codec_type":"video","codec_name":"hevc","width":1280,"height":720,"avg_frame_rate":"25/1"},{"codec_type":"audio","codec_name":"aac","channels":2,"sample_rate":"48000"}],"format":{"format_name":"mov,mp4,m4a,3gp,3g2,mj2","duration":"3.000"}}`
	h := newHarness(t, tools)
	h.post("j1", "mov", fakeMP4)
	h.mustSucceed(h.wait())
	_, body, _ := h.get("/out/meta.json")
	var mj metaJSON
	if err := json.Unmarshal(body, &mj); err != nil {
		t.Fatal(err)
	}
	want := VideoFacts{Codec: "HEVC", Fps: 25, Audio: "AAC, stereo, 48 kHz"}
	if mj.Video == nil || mj.Video.VideoFacts != want {
		t.Errorf("meta = %s", body)
	}
}

func TestCameraNameIsTheModelLedByTheMakeOnlyWhenItAddsSomething(t *testing.T) {
	for _, c := range []struct{ maker, model, want string }{
		{"Apple", "iPhone 15 Pro", "Apple iPhone 15 Pro"},
		{"Canon", "Canon EOS R5", "Canon EOS R5"},
		{"", "Pixel 8", "Pixel 8"},
		{"Apple", "", ""},
	} {
		if got := cameraName(c.maker, c.model); got != c.want {
			t.Errorf("cameraName(%q, %q) = %q, want %q", c.maker, c.model, got, c.want)
		}
	}
}

func TestTakenAtIsARealMomentOrNothing(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"2026:11:24 14:41:05", "2026-11-24T14:41:05"},
		{"0000:00:00 00:00:00", ""},
		{"2026:13:24 14:41:05", ""},
		{"2026-11-24 14:41:05", ""},
		{"yesterday", ""},
	} {
		if got := takenAt(c.in); got != c.want {
			t.Errorf("takenAt(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestCheckInfoRefusesWhatTheWorkerWould(t *testing.T) {
	ok := &PictureInfo{W: 4032, H: 3024, Taken: "2026-11-24T14:41:05", Camera: "Apple iPhone 15 Pro", Lens: "x"}
	if err := checkInfo(ok, kindImage); err != nil {
		t.Fatalf("a good info was refused: %v", err)
	}
	for name, c := range map[string]struct {
		info *PictureInfo
		kind string
	}{
		"on a video":   {ok, kindVideo},
		"a huge side":  {&PictureInfo{W: infoMaxSide + 1, H: 1}, kindImage},
		"bidi":         {&PictureInfo{Camera: "a‮b"}, kindImage},
		"bad moment":   {&PictureInfo{Taken: "2026-13-24T14:41:05"}, kindImage},
		"control char": {&PictureInfo{Camera: "a\x07b"}, kindImage},
		"long name":    {&PictureInfo{Lens: strings.Repeat("x", infoTextRunes+1)}, kindImage},
		"bad shutter":  {&PictureInfo{Shutter: "fast"}, kindImage},
		"huge f-num":   {&PictureInfo{FNum: infoMaxFNumber + 1}, kindImage},
		"huge ISO":     {&PictureInfo{ISO: infoMaxISO + 1}, kindImage},
		"bad software": {&PictureInfo{Software: "a‮b"}, kindImage},
	} {
		if checkInfo(c.info, c.kind) == nil {
			t.Errorf("%s: not refused", name)
		}
	}
}

func TestImageJobPublishesCameraLensAndMomentAndAsksForNothingElse(t *testing.T) {
	tools := newFakeTools(0)
	tools.orientation = "6"
	tools.exif = map[string]string{
		exifMake:  "Apple (Apple, ASCII, 6 components, 6 bytes)",
		exifModel: "iPhone 15 Pro (iPhone 15 Pro, ASCII, 14 components, 14 bytes)",
		exifLens:  "iPhone 15 Pro back camera (iPhone 15 Pro back camera, ASCII, 27 components, 27 bytes)",
		exifTaken: "2026:11:24 14:41:05 (2026:11:24 14:41:05, ASCII, 20 components, 20 bytes)",

		exifFNumber:    "9/5 (f/1.8, Rational, 1 components, 8 bytes)",
		exifShutter:    "1/120 (1/120 sec., Rational, 1 components, 8 bytes)",
		exifISO:        "64 (64, Short, 1 components, 2 bytes)",
		exifSoftware:   "iOS 18.1 (iOS 18.1, ASCII, 9 components, 9 bytes)",
		exifColorSpace: "1 (sRGB, Short, 1 components, 2 bytes)",
		// Present in the file, never asked for.
		"exif-ifd3-GPSLatitude": "51/1 30/1 0/1",
	}
	h := newHarness(t, tools)
	heic := append([]byte{0, 0, 0, 0x18, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0, 0, 0, 0, 'm', 'i', 'f', '1', 'h', 'e', 'i', 'c'}, make([]byte, 32)...)
	h.post("j1", "heic", heic)
	h.mustSucceed(h.wait())
	_, body, _ := h.get("/out/meta.json")
	var meta struct {
		Info map[string]any `json:"info"`
	}
	if err := json.Unmarshal(body, &meta); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"w": 3024.0, "h": 4032.0, "camera": "Apple iPhone 15 Pro", "lens": "iPhone 15 Pro back camera", "taken": "2026-11-24T14:41:05",
		"fnum": 1.8, "shutter": "1/120", "iso": 64.0, "software": "iOS 18.1", "colorSpace": "RGB", "profile": "sRGB"}
	if len(meta.Info) != len(want) {
		t.Fatalf("info = %v", meta.Info)
	}
	for k, v := range want {
		if meta.Info[k] != v {
			t.Errorf("info[%s] = %v, want %v", k, meta.Info[k], v)
		}
	}
	asked := []string{exifMake, exifModel, exifLens, exifTaken, exifFNumber, exifShutter, exifISO, exifSoftware, exifColorSpace}
	for _, c := range tools.called("vipsheader") {
		if f := c.args[1]; strings.HasPrefix(f, "exif-") && !slices.Contains(asked, f) {
			t.Errorf("read the field %s", f)
		}
	}
}

func TestImageWithoutExifStillHasItsSize(t *testing.T) {
	h := newHarness(t, newFakeTools(0))
	heic := append([]byte{0, 0, 0, 0x18, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0, 0, 0, 0, 'm', 'i', 'f', '1', 'h', 'e', 'i', 'c'}, make([]byte, 32)...)
	h.post("j1", "heic", heic)
	h.mustSucceed(h.wait())
	_, body, _ := h.get("/out/meta.json")
	var meta struct {
		Info map[string]any `json:"info"`
	}
	if err := json.Unmarshal(body, &meta); err != nil {
		t.Fatal(err)
	}
	// The pixels' colour model is not an EXIF tag, so it is there with no EXIF at all.
	if len(meta.Info) != 3 || meta.Info["w"] != 4032.0 || meta.Info["h"] != 3024.0 || meta.Info["colorSpace"] != "RGB" {
		t.Fatalf("info = %v", meta.Info)
	}
}
