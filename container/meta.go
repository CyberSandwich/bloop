package main

import (
	"context"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// PictureInfo is what meta.json's `info` says about a picture for the Information rows. It is a fixed list: a
// position, a place or any other EXIF field has no key here, and the Worker's strict schema refuses one.
type PictureInfo struct {
	W      int    `json:"w,omitempty"`
	H      int    `json:"h,omitempty"`
	Taken  string `json:"taken,omitempty"` // the camera's clock as written, no zone: 2026-11-24T14:41:05
	Camera string `json:"camera,omitempty"`
	Lens   string `json:"lens,omitempty"`

	FNum       float64 `json:"fnum,omitempty"`    // the aperture's f-number, one decimal
	Shutter    string  `json:"shutter,omitempty"` // 1/120, or seconds for a long exposure
	ISO        int     `json:"iso,omitempty"`
	Software   string  `json:"software,omitempty"`
	ColorSpace string  `json:"colorSpace,omitempty"` // RGB, Grayscale, CMYK, Lab
	Profile    string  `json:"profile,omitempty"`    // sRGB when the camera says so; an ICC profile is never read
}

// VideoFacts is what the source's first video and audio streams say, shown beside the length and size.
type VideoFacts struct {
	Codec string  `json:"codec,omitempty"`
	Fps   float64 `json:"fps,omitempty"`
	Audio string  `json:"audio,omitempty"`
}

// infoMaxSide bounds a side; the image job's own pixel limit (BLOOP_MAX_IMAGE_PIXELS) caps the product.
const infoMaxSide = 1_000_000

const (
	infoMaxFNumber = 100
	infoMaxISO     = 10_000_000
	infoMaxFps     = 1000
)

// isInvisible is a control or a format character (bidi override, zero-width), which could spoof a displayed name.
func isInvisible(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }

// infoTextRunes bounds camera and lens; the Worker allows 100 UTF-16 units, which 50 runes never exceed.
const infoTextRunes = 50

// exifFields are the only tags read, by their libvips names. Nothing is enumerated: the GPS block is never asked for.
const (
	exifMake  = "exif-ifd0-Make"
	exifModel = "exif-ifd0-Model"
	exifLens  = "exif-ifd2-LensModel"
	exifTaken = "exif-ifd2-DateTimeOriginal"

	exifFNumber    = "exif-ifd2-FNumber"
	exifShutter    = "exif-ifd2-ExposureTime"
	exifISO        = "exif-ifd2-ISOSpeedRatings"
	exifSoftware   = "exif-ifd0-Software"
	exifColorSpace = "exif-ifd2-ColorSpace"
	// headerInterpretation is a libvips header field, not an EXIF tag: the colour model the pixels are in.
	headerInterpretation = "interpretation"
)

const takenLayout = "2006-01-02T15:04:05"

var reExifTime = regexp.MustCompile(`^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$`)

var reExifTail = regexp.MustCompile(`, [A-Za-z]+, \d+ components?, \d+ bytes?\)$`)

// unannotated cuts libvips' "VALUE (RAW, TYPE, N components, N bytes)" back to VALUE. For text the raw repeats the
// value, which tells the annotation's opening from a bracket the value itself holds.
func unannotated(s string) string {
	loc := reExifTail.FindStringIndex(s)
	if loc == nil {
		return s
	}
	inner := s[:loc[0]] // "VALUE (RAW"
	if n := (len(inner) - 2) / 2; n > 0 && inner == inner[:n]+" ("+inner[:n] {
		return inner[:n]
	}
	if i := strings.LastIndex(inner, " ("); i > 0 {
		return inner[:i]
	}
	return s
}

// exifText is a tag's value without libvips' annotation: "Apple (Apple, ASCII, 6 components, 6 bytes)" is "Apple".
// Controls are dropped and the text is cut to infoTextRunes; a tag that is absent reads as empty.
func exifText(raw string) string { return cleanText(unannotated(strings.TrimSpace(raw))) }

// cleanText is text safe to show: invalid UTF-8, controls and format characters dropped, spaces collapsed, cut to
// infoTextRunes. Every text a file supplies goes through it.
func cleanText(s string) string {
	s = strings.Map(func(r rune) rune {
		if isInvisible(r) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	return capRunes(strings.Join(strings.Fields(s), " "), infoTextRunes)
}

// ratio reads a rational ("9/5") or a plain number as a positive finite value; ok is false for anything else.
func ratio(s string) (v float64, ok bool) {
	num, den, found := strings.Cut(s, "/")
	n, err := strconv.ParseFloat(num, 64)
	if err != nil {
		return 0, false
	}
	d := 1.0
	if found {
		if d, err = strconv.ParseFloat(den, 64); err != nil {
			return 0, false
		}
	}
	v = n / d
	return v, v > 0 && !math.IsInf(v, 0)
}

// fNumber is the aperture to one decimal, or 0 when it is missing or beyond the cap.
func fNumber(raw string) float64 {
	v, ok := ratio(raw)
	if !ok || v > infoMaxFNumber {
		return 0
	}
	return math.Round(v*10) / 10
}

var reShutter = regexp.MustCompile(`^(1/[1-9]\d{0,5}|[1-9]\d{0,2}(\.\d)?)$`)

// shutterText is the exposure time as 1/120 (under a second) or seconds to a tenth (1 to 998), or "" for the rest.
func shutterText(raw string) string {
	v, ok := ratio(raw)
	if !ok {
		return ""
	}
	if v < 1 {
		if d := math.Round(1 / v); d <= 999_999 {
			return "1/" + strconv.Itoa(int(d))
		}
		return ""
	}
	if v >= 999 {
		return ""
	}
	return strconv.FormatFloat(math.Round(v*10)/10, 'f', -1, 64)
}

// isoSpeed is the ISO as a whole number, or 0 when it is missing or beyond the cap.
func isoSpeed(raw string) int {
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > infoMaxISO {
		return 0
	}
	return n
}

// colorModel names the colour model libvips read the pixels in, or "" for one that has no plain name.
func colorModel(interpretation string) string {
	switch interpretation {
	case "srgb", "rgb", "rgb16", "scrgb":
		return "RGB"
	case "b-w", "grey16":
		return "Grayscale"
	case "cmyk":
		return "CMYK"
	case "lab", "labq", "labs":
		return "Lab"
	}
	return ""
}

// profileName is the profile EXIF's ColorSpace tag (1 is sRGB) names; anything else says nothing worth showing.
func profileName(raw string) string {
	if raw == "1" {
		return "sRGB"
	}
	return ""
}

// cameraName is the model, led by the make unless the model already says it ("Canon" + "Canon EOS R5"). A make
// alone says too little to show.
func cameraName(maker, model string) string {
	if model == "" {
		return ""
	}
	if maker == "" || strings.HasPrefix(strings.ToLower(model), strings.ToLower(maker)) {
		return model
	}
	return capRunes(maker+" "+model, infoTextRunes)
}

// takenAt turns EXIF's "2024:05:03 14:22:11" into 2024-05-03T14:22:11, or "" for anything that is not a real moment.
func takenAt(text string) string {
	m := reExifTime.FindStringSubmatch(text)
	if m == nil {
		return ""
	}
	iso := m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + m[6]
	if _, err := time.Parse(takenLayout, iso); err != nil {
		return ""
	}
	return iso
}

// readInfo reads the picture's own size (as shown, orientation applied) and its camera, lens and moment taken.
// A tag that is missing or unreadable is left out; reading never fails the job.
func (s *Server) readInfo(ctx context.Context, orig string, w, h int64, turned bool) *PictureInfo {
	if turned {
		w, h = h, w
	}
	info := &PictureInfo{W: int(w), H: int(h)}
	tag := func(name string) string {
		out, err := s.tool(ctx, "vipsheader", "-f", name, orig)
		if err != nil {
			return ""
		}
		return exifText(string(out))
	}
	info.Camera = cameraName(tag(exifMake), tag(exifModel))
	info.Lens = tag(exifLens)
	info.Taken = takenAt(tag(exifTaken))
	info.FNum = fNumber(tag(exifFNumber))
	info.Shutter = shutterText(tag(exifShutter))
	info.ISO = isoSpeed(tag(exifISO))
	info.Software = tag(exifSoftware)
	info.ColorSpace = colorModel(tag(headerInterpretation))
	info.Profile = profileName(tag(exifColorSpace))
	return info
}

// readVideoFacts reads the source's codec, frame rate and sound from its probe; a stream that is missing leaves its
// facts out.
func readVideoFacts(p probe) VideoFacts {
	var f VideoFacts
	if v, ok := p.first("video"); ok {
		f.Codec = codecName(v.CodecName)
		if fps, ok := ratio(v.FrameRate); ok && fps <= infoMaxFps {
			f.Fps = math.Round(fps*100) / 100
		}
	}
	if a, ok := p.first("audio"); ok {
		f.Audio = audioText(a)
	}
	return f
}

var codecNames = map[string]string{
	"h264": "H.264", "hevc": "HEVC", "vp8": "VP8", "vp9": "VP9", "av1": "AV1", "mpeg4": "MPEG-4",
	"mpeg2video": "MPEG-2", "prores": "ProRes", "mjpeg": "Motion JPEG", "wmv3": "WMV", "theora": "Theora",
	"aac": "AAC", "mp3": "MP3", "opus": "Opus", "vorbis": "Vorbis", "flac": "FLAC", "ac3": "AC-3", "eac3": "E-AC-3",
	"alac": "ALAC",
}

// codecName is a codec's usual name, or ffprobe's own short name in capitals.
func codecName(name string) string {
	if n, ok := codecNames[name]; ok {
		return n
	}
	return cleanText(strings.ToUpper(name))
}

// audioText is "AAC, stereo, 48 kHz": the codec, the channels as a word up to two, then the rate.
func audioText(a stream) string {
	parts := []string{codecName(a.CodecName)}
	switch {
	case a.Channels == 1:
		parts = append(parts, "mono")
	case a.Channels == 2:
		parts = append(parts, "stereo")
	case a.Channels > 2:
		parts = append(parts, strconv.Itoa(a.Channels)+" channels")
	}
	if hz, err := strconv.Atoi(a.SampleRate); err == nil && hz > 0 {
		parts = append(parts, strconv.FormatFloat(float64(hz)/1000, 'f', -1, 64)+" kHz")
	}
	return cleanText(strings.Join(parts, ", "))
}

// checkVideoFacts is the container's own look at a video's facts, the same rules the Worker applies again.
func checkVideoFacts(f VideoFacts) error {
	if f.Fps < 0 || f.Fps > infoMaxFps {
		return invalid("meta.json video has a frame rate of %v", f.Fps)
	}
	return checkText(f.Codec, f.Audio)
}

// checkText refuses a name that is not valid UTF-8, is over the cap or holds a control or format character.
func checkText(names ...string) error {
	for _, t := range names {
		if !utf8.ValidString(t) || utf8.RuneCountInString(t) > infoTextRunes || strings.ContainsFunc(t, isInvisible) {
			return invalid("meta.json has a bad name")
		}
	}
	return nil
}

// checkInfo is the container's own look at what it is about to publish, the same rules the Worker applies again.
func checkInfo(info *PictureInfo, kind string) error {
	if info == nil {
		return nil
	}
	if kind != kindImage {
		return invalid("meta.json info on a %s", kind)
	}
	if info.W < 0 || info.H < 0 || info.W > infoMaxSide || info.H > infoMaxSide {
		return invalid("meta.json info has size %d x %d", info.W, info.H)
	}
	if _, err := time.Parse(takenLayout, info.Taken); info.Taken != "" && err != nil {
		return invalid("meta.json info taken is not a moment")
	}
	if info.FNum < 0 || info.FNum > infoMaxFNumber || info.ISO < 0 || info.ISO > infoMaxISO {
		return invalid("meta.json info has an aperture of %v or an ISO of %d", info.FNum, info.ISO)
	}
	if info.Shutter != "" && !reShutter.MatchString(info.Shutter) {
		return invalid("meta.json info has a bad shutter")
	}
	return checkText(info.Camera, info.Lens, info.Software, info.ColorSpace, info.Profile)
}
