package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	nsA = "http://schemas.openxmlformats.org/drawingml/2006/main"
	nsP = "http://schemas.openxmlformats.org/presentationml/2006/main"
	nsR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

	maxPartBytes = 16 << 20 // the largest XML part we parse
	maxNoteRunes = 4000
)

// Limits bound what a package may unpack to.
type Limits struct {
	MaxUnpacked int64 // decompressed total, declared and actual
	MaxEntries  int
}

// Note is one slide's speaker notes. n is the 1-based slide number.
type Note struct {
	N    int    `json:"n"`
	Text string `json:"text"`
}

// SlideTiming is one slide's animation shape: hidden, the click groups of its main sequence, whether
// the first group starts by itself (with or after the previous), and whether an interactive sequence
// or anything the reader cannot count is present (the slide cannot be stepped).
type SlideTiming struct {
	Hidden   bool `json:"hidden"`
	Clicks   int  `json:"clicks"`
	Auto     bool `json:"auto"`
	Triggers bool `json:"triggers"`
}

const (
	maxTimingSlides = 2000
	maxSlideClicks  = 1000
)

// Analysis is what the Go inspector learns about an OOXML package without converting it.
type Analysis struct {
	Notes  []Note
	Timing []SlideTiming // every slide in presentation order, hidden included, up to one visible slide past maxPages
	Fonts  []string      // every typeface the package names, deduplicated, sorted
	Motion bool          // any animation or transition
	Media  bool          // any embedded audio or video
}

// verifyArchive refuses a package that would unpack past the limits. Declared sizes are checked
// first (cheap), then each entry is actually inflated up to its declared size plus one byte, so a
// header that lies about its size still trips the total.
func verifyArchive(zr *zip.Reader, lim Limits) error {
	if len(zr.File) > lim.MaxEntries {
		return errors.New("too many entries")
	}
	var declared uint64
	for _, f := range zr.File {
		declared += f.UncompressedSize64
		if declared > uint64(lim.MaxUnpacked) {
			return errBombSize
		}
	}
	var actual int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return fmt.Errorf("open %s: %w", f.Name, err)
		}
		n, err := io.Copy(io.Discard, io.LimitReader(rc, int64(f.UncompressedSize64)+1))
		rc.Close()
		if err != nil {
			return fmt.Errorf("read %s: %w", f.Name, err)
		}
		actual += n
		if uint64(n) > f.UncompressedSize64 || actual > lim.MaxUnpacked {
			return errBombSize
		}
	}
	return nil
}

var errBombSize = errors.New("archive unpacks past the limit")

// pkg indexes a package's entries by name and meters every byte read from them, so a package that
// makes the analyzer inflate the same part over and over still stops at the unpack limit.
type pkg struct {
	list   []*zip.File
	byName map[string]*zip.File
	left   int64 // inflate budget remaining
	over   bool  // the budget ran out: every later read fails
}

func newPkg(zr *zip.Reader, maxUnpacked int64) *pkg {
	p := &pkg{list: zr.File, byName: make(map[string]*zip.File, len(zr.File)), left: maxUnpacked}
	for _, f := range zr.File {
		p.byName[f.Name] = f
	}
	return p
}

// read returns one entry, capped at maxPartBytes and at what is left of the budget.
func (p *pkg) read(f *zip.File) ([]byte, bool) {
	if p.over {
		return nil, false
	}
	rc, err := f.Open()
	if err != nil {
		return nil, false
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, min(maxPartBytes, p.left+1)))
	p.left -= int64(len(b))
	if p.left < 0 {
		p.over = true
		return nil, false
	}
	return b, err == nil
}

// part returns the named entry, or false when absent or unreadable.
func (p *pkg) part(name string) ([]byte, bool) {
	f, ok := p.byName[name]
	if !ok {
		return nil, false
	}
	return p.read(f)
}

type relationship struct{ id, typ, target string }

func parseRels(b []byte) []relationship {
	var out []relationship
	d := xml.NewDecoder(bytes.NewReader(b))
	for {
		tok, err := d.Token()
		if err != nil {
			return out
		}
		if el, ok := tok.(xml.StartElement); ok && el.Name.Local == "Relationship" {
			var r relationship
			for _, a := range el.Attr {
				switch a.Name.Local {
				case "Id":
					r.id = a.Value
				case "Type":
					r.typ = a.Value
				case "Target":
					r.target = a.Value
				}
			}
			out = append(out, r)
		}
	}
}

// resolve turns a relationship target into a part name, relative to the part that owns the rels.
func resolve(ownerDir, target string) string {
	if strings.HasPrefix(target, "/") {
		return strings.TrimPrefix(path.Clean(target), "/")
	}
	return path.Join(ownerDir, target)
}

func relsName(part string) string {
	return path.Join(path.Dir(part), "_rels", path.Base(part)+".rels")
}

func relOfType(rels []relationship, suffix string) (relationship, bool) {
	for _, r := range rels {
		if strings.HasSuffix(r.typ, suffix) {
			return r, true
		}
	}
	return relationship{}, false
}

// slideParts lists the slide part names in presentation order, each once: a list that names one part
// many times is not a longer deck. It stops when ctx ends.
func slideParts(ctx context.Context, p *pkg) []string {
	pres, ok := p.part("ppt/presentation.xml")
	if !ok {
		return nil
	}
	seen := map[string]bool{}
	relsBytes, _ := p.part(relsName("ppt/presentation.xml"))
	byID := map[string]string{}
	for _, r := range parseRels(relsBytes) {
		byID[r.id] = resolve("ppt", r.target)
	}
	var out []string
	d := xml.NewDecoder(bytes.NewReader(pres))
	for {
		tok, err := d.Token()
		if err != nil || ctx.Err() != nil {
			return out
		}
		el, ok := tok.(xml.StartElement)
		if !ok || el.Name.Local != "sldId" {
			continue
		}
		for _, a := range el.Attr {
			if a.Name.Space == nsR && a.Name.Local == "id" {
				if part, ok := byID[a.Value]; ok && !seen[part] {
					seen[part] = true
					out = append(out, part)
				}
			}
		}
	}
}

// notesText returns the text of the body placeholder of one notes slide, paragraphs joined by
// newlines. Slide image, slide number, header, footer and date placeholders are not notes.
func notesText(b []byte) string {
	d := xml.NewDecoder(bytes.NewReader(b))
	type shape struct {
		hasPh   bool
		phType  string
		paras   []string
		current strings.Builder
		inPara  bool
	}
	var stack []*shape
	var inText bool
	var out []string
	flush := func(s *shape) {
		if s.inPara {
			s.paras = append(s.paras, s.current.String())
			s.current.Reset()
			s.inPara = false
		}
	}
	for {
		tok, err := d.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch {
			case t.Name.Space == nsP && t.Name.Local == "sp":
				stack = append(stack, &shape{})
			case len(stack) == 0:
			case t.Name.Space == nsP && t.Name.Local == "ph":
				s := stack[len(stack)-1]
				s.hasPh = true
				for _, a := range t.Attr {
					if a.Name.Local == "type" {
						s.phType = a.Value
					}
				}
			case t.Name.Space == nsA && t.Name.Local == "p":
				s := stack[len(stack)-1]
				flush(s)
				s.inPara = true
			case t.Name.Space == nsA && t.Name.Local == "br":
				stack[len(stack)-1].current.WriteByte('\n')
			case t.Name.Space == nsA && t.Name.Local == "t":
				inText = true
			}
		case xml.CharData:
			if inText && len(stack) > 0 {
				stack[len(stack)-1].current.Write(t)
			}
		case xml.EndElement:
			switch {
			case t.Name.Space == nsA && t.Name.Local == "t":
				inText = false
			case t.Name.Space == nsP && t.Name.Local == "sp" && len(stack) > 0:
				s := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				flush(s)
				if s.hasPh && (s.phType == "body" || s.phType == "") {
					out = append(out, s.paras...)
				}
			}
		}
	}
	return strings.TrimSpace(stripControls(strings.Join(out, "\n")))
}

func capRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

var (
	reLatin   = regexp.MustCompile(`<(?:\w+:)?latin\b[^>]*\btypeface="([^"]*)"`)
	reRFonts  = regexp.MustCompile(`\bw:(?:ascii|hAnsi)="([^"]*)"`)
	reWFont   = regexp.MustCompile(`<w:font\b[^>]*\bw:name="([^"]*)"`)
	reXlsName = regexp.MustCompile(`<name\b[^>]*\bval="([^"]*)"`)
	reMotion  = regexp.MustCompile(`<(?:\w+:)?(?:timing|transition)[\s>/]`)
	reMedia   = regexp.MustCompile(`Type="[^"]*/(?:video|audio|media)"`)
)

var mediaExts = map[string]bool{
	".mp4": true, ".m4v": true, ".mov": true, ".wmv": true, ".avi": true, ".mpg": true, ".mpeg": true, ".webm": true,
	".mp3": true, ".m4a": true, ".wav": true, ".wma": true, ".mid": true, ".midi": true, ".aac": true, ".flac": true, ".ogg": true,
}

// analyzeOOXML reads notes, fonts, motion and media out of a pptx, docx or xlsx. It stops with
// ctx's error when ctx ends and with errBombSize when the parts it reads inflate past the budget
// newPkg was given; notes are read for at most maxPages visible slides.
func analyzeOOXML(ctx context.Context, p *pkg, maxPages int) (Analysis, error) {
	var a Analysis
	fonts := map[string]string{} // lower-case -> first spelling seen
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" || strings.HasPrefix(name, "+") {
			return
		}
		if _, seen := fonts[strings.ToLower(name)]; !seen {
			fonts[strings.ToLower(name)] = name
		}
	}
	unseen := notesThemes(p)
	for _, f := range p.list {
		if err := ctx.Err(); err != nil {
			return a, err
		}
		name := f.Name
		lower := strings.ToLower(name)
		if mediaExts[path.Ext(lower)] && (strings.HasPrefix(lower, "ppt/media/") || strings.HasPrefix(lower, "ppt/embeddings/")) {
			a.Media = true
		}
		if !strings.HasSuffix(lower, ".xml") && !strings.HasSuffix(lower, ".rels") {
			continue
		}
		inDeck := strings.HasPrefix(name, "ppt/slides/") || strings.HasPrefix(name, "ppt/slideLayouts/") || strings.HasPrefix(name, "ppt/slideMasters/")
		switch {
		case strings.HasSuffix(lower, ".rels") && strings.HasPrefix(name, "ppt/slides/"):
			b, _ := p.read(f)
			if reMedia.Match(b) {
				a.Media = true
			}
		case inDeck && strings.HasSuffix(lower, ".xml"):
			b, _ := p.read(f)
			if reMotion.Match(b) {
				a.Motion = true
			}
			for _, m := range reLatin.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
		case strings.HasPrefix(name, "ppt/theme/") && !unseen[name]:
			b, _ := p.read(f)
			for _, m := range reLatin.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
		case name == "word/fontTable.xml":
			b, _ := p.read(f)
			for _, m := range reWFont.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
		case strings.HasPrefix(name, "word/") && strings.HasSuffix(lower, ".xml"):
			b, _ := p.read(f)
			for _, m := range reRFonts.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
			for _, m := range reLatin.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
		case name == "xl/styles.xml":
			b, _ := p.read(f)
			for _, m := range reXlsName.FindAllSubmatch(b, -1) {
				add(string(m[1]))
			}
		}
	}
	for _, v := range fonts {
		a.Fonts = append(a.Fonts, v)
	}
	sort.Strings(a.Fonts)
	n := 0
	for _, part := range slideParts(ctx, p) {
		if err := ctx.Err(); err != nil {
			return a, err
		}
		if len(a.Timing) >= maxTimingSlides {
			break
		}
		slide, readable := p.part(part)
		t := slideTiming(slide)
		t.Triggers = t.Triggers || !readable // a slide that cannot be read cannot be stepped
		a.Timing = append(a.Timing, t)
		if t.Hidden {
			continue // LibreOffice leaves hidden slides out of the PDF, so they take no page number
		}
		n++
		if n > maxPages {
			break // one visible slide past the cap stays in Timing, so a capped deck reads as one
		}
		rels, _ := p.part(relsName(part))
		r, ok := relOfType(parseRels(rels), "/notesSlide")
		if !ok {
			continue
		}
		b, ok := p.part(resolve(path.Dir(part), r.target))
		if !ok {
			continue
		}
		if text := notesText(b); text != "" {
			a.Notes = append(a.Notes, Note{N: n, Text: capRunes(text, maxNoteRunes)})
		}
	}
	if err := ctx.Err(); err != nil {
		return a, err
	}
	if p.over {
		return a, errBombSize
	}
	return a, nil
}

// notesThemes names the themes only the notes and handout pages use. PowerPoint gives those pages the Office theme
// whatever the slides use, and no screen shows them, so their fonts are never missing.
func notesThemes(p *pkg) map[string]bool {
	out := map[string]bool{}
	for _, master := range []string{"ppt/notesMasters/notesMaster1.xml", "ppt/handoutMasters/handoutMaster1.xml"} {
		b, _ := p.part(relsName(master))
		if r, ok := relOfType(parseRels(b), "/theme"); ok {
			out[resolve(path.Dir(master), r.target)] = true
		}
	}
	return out
}

func attrOf(el xml.StartElement, name string) string {
	for _, a := range el.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

// slideTiming reads one slide's timing tree: the click groups of its main sequence (one per
// clickEffect), whether its first effect is with or after the previous one, and whether an
// interactive sequence is present. A slide that does not parse, or has more clicks than
// maxSlideClicks, is marked Triggers so it is never stepped.
func slideTiming(b []byte) SlideTiming {
	t := SlideTiming{Hidden: slideHidden(b)}
	d := xml.NewDecoder(bytes.NewReader(b))
	depth, mainDepth := 0, 0 // mainDepth: depth of the open main sequence, 0 outside it
	noEffect := true
	for {
		tok, err := d.Token()
		if err != nil {
			t.Triggers = t.Triggers || err != io.EOF
			break
		}
		switch el := tok.(type) {
		case xml.StartElement:
			depth++
			if el.Name.Space != nsP || el.Name.Local != "cTn" {
				continue
			}
			switch attrOf(el, "nodeType") {
			case "interactiveSeq":
				t.Triggers = true
			case "mainSeq":
				if mainDepth == 0 {
					mainDepth = depth
				}
			case "clickEffect":
				if mainDepth > 0 {
					t.Clicks++
					noEffect = false
				}
			case "withEffect", "afterEffect":
				if mainDepth > 0 {
					t.Auto = t.Auto || noEffect
					noEffect = false
				}
			}
		case xml.EndElement:
			if depth == mainDepth {
				mainDepth = 0
			}
			depth--
		}
	}
	if t.Clicks > maxSlideClicks {
		t.Clicks, t.Triggers = maxSlideClicks, true
	}
	return t
}

// slideHidden reports whether a slide part's root says show="0".
func slideHidden(b []byte) bool {
	d := xml.NewDecoder(bytes.NewReader(b))
	for {
		tok, err := d.Token()
		if err != nil {
			return false
		}
		if el, ok := tok.(xml.StartElement); ok {
			for _, a := range el.Attr {
				if a.Name.Local == "show" && (a.Value == "0" || a.Value == "false") {
					return true
				}
			}
			return false
		}
	}
}

// stripControls drops every control character except a newline.
func stripControls(s string) string {
	return strings.Map(func(r rune) rune {
		if r != '\n' && unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
}

const (
	maxFontsMissing = 50
	maxFontRunes    = 100
)

// capFonts bounds the fontsMissing list: names cut to maxFontRunes, sorted, at most maxFontsMissing.
func capFonts(names []string) []string {
	out := make([]string, 0, min(len(names), maxFontsMissing))
	for _, n := range names {
		n = strings.TrimSpace(strings.Map(func(r rune) rune {
			if unicode.IsControl(r) {
				return -1
			}
			return r
		}, n))
		if n != "" {
			out = append(out, capRunes(n, maxFontRunes))
		}
	}
	sort.Strings(out)
	return out[:min(len(out), maxFontsMissing)]
}

// metricAliases are families LibreOffice draws with a font we ship that keeps the text where it was: the same widths
// (measured against Office's own files, a line within 1.5%), or the symbols LibreOffice recodes to OpenSymbol. A deck
// that names them is not missing anything. fontconfig picks the stand-in: its 30-metric-aliases.conf, then fonts.conf.
var metricAliases = map[string]string{
	"calibri": "carlito", "cambria": "caladea",
	"arial": "liberation sans", "helvetica": "liberation sans", "arial narrow": "liberation sans narrow",
	"times new roman": "liberation serif", "times": "liberation serif",
	"courier new": "liberation mono", "courier": "liberation mono",
	"calibri light": "carlito", "century gothic": "tex gyre adventor", "bookman old style": "tex gyre bonum",
	"palatino linotype": "tex gyre pagella", "book antiqua": "tex gyre pagella",
	"century schoolbook": "tex gyre schola", "monotype corsiva": "tex gyre chorus",
	"symbol": "opensymbol", "webdings": "opensymbol",
	"wingdings": "opensymbol", "wingdings 2": "opensymbol", "wingdings 3": "opensymbol",
}

// missingFonts returns the names in used that neither an installed family nor a metric alias covers.
// installed holds lower-case family names.
func missingFonts(used []string, installed map[string]bool) []string {
	out := []string{}
	for _, name := range used {
		l := strings.ToLower(name)
		if installed[l] {
			continue
		}
		if alias, ok := metricAliases[l]; ok && installed[alias] {
			continue
		}
		out = append(out, name)
	}
	return out
}

var (
	reSubsetTag = regexp.MustCompile(`^[A-Z]{6}\+`)
	reFaceStyle = regexp.MustCompile(`^(?:regular|roman)?(?:bold)?(?:italic|oblique)?(?:mt)?$`)
)

// fontKey is a font name as its letters and digits alone: a PDF writes "Open Sans" as OpenSans or Open-Sans.
func fontKey(name string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, name)
}

// notDrawn drops from missing the families `pdffonts` lists in the converted PDF. None of them is installed, so the
// only place such a font can have come from is the document, which carried it.
func notDrawn(missing []string, pdffonts []byte) []string {
	var faces []string
	for i, line := range strings.Split(string(pdffonts), "\n") {
		if f := strings.Fields(line); i > 1 && len(f) > 0 { // two header lines
			faces = append(faces, fontKey(reSubsetTag.ReplaceAllString(f[0], "")))
		}
	}
	out := []string{}
	for _, name := range missing {
		key := fontKey(name)
		if !slices.ContainsFunc(faces, func(face string) bool {
			style, ok := strings.CutPrefix(face, key)
			return ok && key != "" && reFaceStyle.MatchString(style)
		}) {
			out = append(out, name)
		}
	}
	return out
}

// parseFcList reads `fc-list : family` output: one line per face, comma-separated alias names.
func parseFcList(b []byte) map[string]bool {
	out := map[string]bool{}
	for _, line := range strings.Split(string(b), "\n") {
		for _, fam := range strings.Split(line, ",") {
			if fam = strings.ToLower(strings.TrimSpace(fam)); fam != "" {
				out[fam] = true
			}
		}
	}
	return out
}
