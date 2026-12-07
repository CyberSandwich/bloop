package main

import (
	"encoding/json"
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
	want := map[string]any{"w": 3024.0, "h": 4032.0, "camera": "Apple iPhone 15 Pro", "lens": "iPhone 15 Pro back camera", "taken": "2026-11-24T14:41:05"}
	if len(meta.Info) != len(want) {
		t.Fatalf("info = %v", meta.Info)
	}
	for k, v := range want {
		if meta.Info[k] != v {
			t.Errorf("info[%s] = %v, want %v", k, meta.Info[k], v)
		}
	}
	for _, c := range tools.called("vipsheader") {
		if f := c.args[1]; strings.HasPrefix(f, "exif-") && f != exifMake && f != exifModel && f != exifLens && f != exifTaken {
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
	if len(meta.Info) != 2 || meta.Info["w"] != 4032.0 || meta.Info["h"] != 3024.0 {
		t.Fatalf("info = %v", meta.Info)
	}
}
