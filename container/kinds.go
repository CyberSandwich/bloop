package main

import "bytes"

// Job kinds: what the converter does with an input, chosen by the extension given to /job/start.
const (
	kindDeck  = "deck"
	kindDoc   = "doc"
	kindSheet = "sheet"
	kindPDF   = "pdf"
	kindText  = "text"
	kindVideo = "video"
	kindImage = "image"
)

var kindByExt = map[string]string{
	"pptx": kindDeck, "ppsx": kindDeck, "ppt": kindDeck, "pps": kindDeck, "odp": kindDeck,
	"docx": kindDoc, "doc": kindDoc, "odt": kindDoc, "rtf": kindDoc,
	"xlsx": kindSheet, "xls": kindSheet, "ods": kindSheet,
	"pdf": kindPDF,
	"txt": kindText, "csv": kindText, "md": kindText,
	"mp4": kindVideo, "mov": kindVideo, "m4v": kindVideo, "webm": kindVideo,
	"heic": kindImage, "heif": kindImage,
	"jpg": kindImage, "jpeg": kindImage, "png": kindImage, "webp": kindImage, "gif": kindImage,
}

// canonicalExt returns the allowlisted extension equal to ext, so a path is built from the table's own
// string and never from request input.
func canonicalExt(ext string) (string, bool) {
	for k := range kindByExt {
		if k == ext {
			return k, true
		}
	}
	return "", false
}

// Error codes in /job/status. Machine-readable and stable; the detail goes to the container log only.
const (
	errBadMagic      = "bad_magic"
	errBadArchive    = "bad_archive"
	errBomb          = "bomb"
	errTooLarge      = "too_large"
	errBadPageSize   = "bad_page_size"
	errBadMedia      = "bad_media"
	errConvertFailed = "convert_failed"
	errOutputInvalid = "output_invalid"
	errTimeout       = "timeout"
	errUpload        = "upload_failed"
	errInternal      = "internal"
)

var (
	magicZip  = []byte("PK\x03\x04")
	magicCFB  = []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}
	magicEBML = []byte{0x1A, 0x45, 0xDF, 0xA3}
	magicJPEG = []byte{0xFF, 0xD8, 0xFF}
	magicPNG  = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'}
)

var heicBrands = []string{"heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"}

// atoms that may open a QuickTime or MP4 file when there is no ftyp box.
var movAtoms = []string{"ftyp", "moov", "mdat", "wide", "free", "skip"}

// magicOK reports whether head, the first bytes of the upload, matches what ext claims.
func magicOK(ext string, head []byte) bool {
	switch ext {
	case "pptx", "ppsx", "docx", "xlsx", "odp", "odt", "ods":
		return bytes.HasPrefix(head, magicZip)
	case "ppt", "pps", "doc", "xls":
		return bytes.HasPrefix(head, magicCFB)
	case "rtf":
		return bytes.HasPrefix(head, []byte("{\\rtf"))
	case "pdf":
		return bytes.Contains(head[:min(len(head), 1024)], []byte("%PDF-"))
	case "txt":
		return textOK(head, true)
	case "csv", "md":
		return textOK(head, false)
	case "webm":
		return bytes.HasPrefix(head, magicEBML)
	case "mp4", "mov", "m4v":
		return len(head) >= 8 && containsStr(movAtoms, string(head[4:8]))
	case "heic", "heif":
		return heicBrandOK(head)
	case "jpg", "jpeg":
		return bytes.HasPrefix(head, magicJPEG)
	case "png":
		return bytes.HasPrefix(head, magicPNG)
	case "gif":
		return bytes.HasPrefix(head, []byte("GIF87a")) || bytes.HasPrefix(head, []byte("GIF89a"))
	case "webp":
		return len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP"
	}
	return false
}

// textOK accepts text: a non-empty head with no NUL byte, or a UTF-16 byte-order mark when utf16 is allowed (LibreOffice
// detects it for txt; the csv filter is pinned to UTF-8 and goldmark reads only UTF-8).
func textOK(head []byte, utf16 bool) bool {
	if utf16 && (bytes.HasPrefix(head, []byte{0xFF, 0xFE}) || bytes.HasPrefix(head, []byte{0xFE, 0xFF})) {
		return true
	}
	return len(head) > 0 && !bytes.Contains(head, []byte{0})
}

// heicBrandOK accepts an ftyp box whose major or compatible brand is a HEIF image brand. AVIF is refused.
func heicBrandOK(head []byte) bool {
	if len(head) < 16 || string(head[4:8]) != "ftyp" {
		return false
	}
	size := int(head[0])<<24 | int(head[1])<<16 | int(head[2])<<8 | int(head[3])
	if size < 16 || size > len(head) {
		size = len(head)
	}
	if containsStr(heicBrands, string(head[8:12])) {
		return true
	}
	for i := 16; i+4 <= size; i += 4 {
		if containsStr(heicBrands, string(head[i:i+4])) {
			return true
		}
	}
	return false
}

func containsStr(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}
