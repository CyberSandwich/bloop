package main

import (
	"context"
	"regexp"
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
}

// infoMaxSide bounds a side; the image job's own pixel limit (BLOOP_MAX_IMAGE_PIXELS) caps the product.
const infoMaxSide = 1_000_000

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
func exifText(raw string) string {
	s := unannotated(strings.TrimSpace(raw))
	s = strings.Map(func(r rune) rune {
		if isInvisible(r) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	return capRunes(strings.Join(strings.Fields(s), " "), infoTextRunes)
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
	return info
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
	for _, t := range []string{info.Camera, info.Lens} {
		if !utf8.ValidString(t) || utf8.RuneCountInString(t) > infoTextRunes || strings.ContainsFunc(t, isInvisible) {
			return invalid("meta.json info has a bad name")
		}
	}
	return nil
}
