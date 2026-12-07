package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func effectXML(nodeType string) string {
	return `<p:par><p:cTn nodeType="` + nodeType + `"><p:childTnLst/></p:cTn></p:par>`
}

func seqXML(nodeType string, effects ...string) string {
	return `<p:seq><p:cTn nodeType="` + nodeType + `"><p:childTnLst>` + strings.Join(effects, "") + `</p:childTnLst></p:cTn></p:seq>`
}

func timingXML(seqs ...string) string {
	return `<p:timing><p:tnLst><p:par><p:cTn nodeType="tmRoot"><p:childTnLst>` + strings.Join(seqs, "") + `</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`
}

func TestSlideTiming(t *testing.T) {
	click, with, after := effectXML("clickEffect"), effectXML("withEffect"), effectXML("afterEffect")
	cut := timingXML(seqXML("mainSeq", click))
	cut = cut[:strings.Index(cut, "</p:childTnLst></p:cTn></p:seq>")]
	for _, c := range []struct {
		name, root, inner string
		want              SlideTiming
	}{
		{"no timing", "", "", SlideTiming{}},
		{"click groups", "", timingXML(seqXML("mainSeq", click, with, click)), SlideTiming{Clicks: 2}},
		{"a first group with the previous starts by itself", "", timingXML(seqXML("mainSeq", with, click)), SlideTiming{Clicks: 1, Auto: true}},
		{"a first group after the previous starts by itself", "", timingXML(seqXML("mainSeq", after)), SlideTiming{Auto: true}},
		{"an auto effect after a click is not an auto start", "", timingXML(seqXML("mainSeq", click, with)), SlideTiming{Clicks: 1}},
		{"hidden", ` show="0"`, "", SlideTiming{Hidden: true}},
		{"an interactive sequence is a trigger, never a click", "", timingXML(seqXML("mainSeq", click), seqXML("interactiveSeq", click, click)), SlideTiming{Clicks: 1, Triggers: true}},
		{"effects outside the main sequence are not clicks", "", timingXML(seqXML("other", click)), SlideTiming{}},
		{"a tree that does not parse cannot be stepped", "", cut, SlideTiming{Clicks: 1, Triggers: true}},
		{"more clicks than the cap cannot be stepped", "", timingXML(seqXML("mainSeq", slices.Repeat([]string{click}, maxSlideClicks+1)...)), SlideTiming{Clicks: maxSlideClicks, Triggers: true}},
	} {
		x := []byte(hdr + `<p:sld` + nsAttr + c.root + `><p:cSld/>` + c.inner + `</p:sld>`)
		if got := slideTiming(x); got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestAnalyzeTimingKeepsHiddenSlidesAndStopsOneVisibleSlidePastTheCap(t *testing.T) {
	zr := openZip(t, deckN(5, nil, []int{2}, nil))
	a, err := analyzeOOXML(context.Background(), newPkg(zr, 1<<30), 2)
	if err != nil {
		t.Fatal(err)
	}
	var hidden []bool
	for _, s := range a.Timing {
		hidden = append(hidden, s.Hidden)
	}
	if want := []bool{false, true, false, false}; !slices.Equal(hidden, want) {
		t.Fatalf("hidden = %v, want %v (slide 4 is the visible slide past the cap of 2)", hidden, want)
	}
}

// timedDeck is a pptx whose slides hold the given XML after an empty cSld, in order.
func timedDeck(slides ...string) []byte {
	pres := hdr + `<p:presentation` + nsAttr + `><p:sldIdLst>`
	var presRels [][3]string
	var entries [][2]string
	for i, inner := range slides {
		n := i + 1
		pres += fmt.Sprintf(`<p:sldId id="%d" r:id="rId%d"/>`, 255+n, 10+n)
		presRels = append(presRels, [3]string{fmt.Sprintf("rId%d", 10+n), "slide", fmt.Sprintf("slides/slide%d.xml", n)})
		entries = append(entries, [2]string{fmt.Sprintf("ppt/slides/slide%d.xml", n), hdr + `<p:sld` + nsAttr + `><p:cSld/>` + inner + `</p:sld>`})
	}
	entries = append(entries,
		[2]string{"ppt/presentation.xml", pres + `</p:sldIdLst></p:presentation>`},
		[2]string{"ppt/_rels/presentation.xml.rels", rels(presRels...)},
	)
	return mkZip(entries...)
}

// odpPage is one draw:page whose main sequence has the given number of on-click groups; an
// interactive sequence adds one more on-click that is not a slide click.
func odpPage(clicks int, interactive bool) string {
	main := strings.Repeat(`<anim:par presentation:node-type="on-click"/><anim:par presentation:node-type="with-previous"/>`, clicks)
	s := `<draw:page draw:name="p"><anim:par presentation:node-type="timing-root"><anim:seq presentation:node-type="main-sequence">` + main + `</anim:seq>`
	if interactive {
		s += `<anim:seq presentation:node-type="interactive-sequence"><anim:par presentation:node-type="on-click"/></anim:seq>`
	}
	return s + `</anim:par></draw:page>`
}

func odpContent(pages ...string) string {
	return hdr + `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="` + nsDraw + `" xmlns:anim="` + nsAnim + `" xmlns:presentation="` + nsPres + `"><office:body><office:presentation>` +
		strings.Join(pages, "") + `</office:presentation></office:body></office:document-content>`
}

func TestOdpClicksCountOnlyTheMainSequencePerPage(t *testing.T) {
	got, err := odpClicks([]byte(odpContent(odpPage(2, true), odpPage(0, false), odpPage(1, false))))
	if err != nil || !slices.Equal(got, []int{2, 0, 1}) {
		t.Fatalf("got %v, %v", got, err)
	}
	if _, err := odpClicks([]byte(odpContent(odpPage(1, false))[:200])); err == nil {
		t.Fatal("a truncated content.xml was counted")
	}
}

func TestADeckIsKeptOnlyWhenItsReexportKeptEveryClickGroup(t *testing.T) {
	click := effectXML("clickEffect")
	clicked := func(n int) string { return timingXML(seqXML("mainSeq", slices.Repeat([]string{click}, n)...)) }
	reexport := timedDeck(clicked(2), "")
	for _, c := range []struct {
		name, ext     string
		original      []byte
		reexport      []byte
		deck          bool
		timingEntries int
	}{
		{name: "an odp whose counts match", ext: "odp", original: mkZip([2]string{"content.xml", odpContent(odpPage(2, false), odpPage(0, false))}), reexport: reexport, deck: true, timingEntries: 2},
		{name: "an odp whose re-export lost a click", ext: "odp", original: mkZip([2]string{"content.xml", odpContent(odpPage(3, false), odpPage(0, false))}), reexport: reexport},
		{name: "an odp whose re-export lost a slide", ext: "odp", original: mkZip([2]string{"content.xml", odpContent(odpPage(2, false))}), reexport: reexport},
		{name: "an odp with no motion", ext: "odp", original: mkZip([2]string{"content.xml", odpContent(odpPage(0, false))}), reexport: timedDeck("")},
		{name: "a binary ppt has no loss check", ext: "ppt", original: cfbMagic, reexport: reexport},
		{name: "a pptx plays its original and needs no re-export", ext: "pptx", original: timedDeck(clicked(2), ""), reexport: reexport, timingEntries: 2},
	} {
		t.Run(c.name, func(t *testing.T) {
			tools := newFakeTools(2)
			tools.pptxOut = c.reexport
			h := newHarness(t, tools)
			h.post("j1", c.ext, c.original)
			m := h.mustSucceed(h.wait())
			if _, listed := m.Groups[groupDeck]; listed != c.deck || m.has(deckPath) != c.deck {
				t.Fatalf("deck group listed %v, deck.pptx listed %v, want %v", listed, m.has(deckPath), c.deck)
			}
			if c.deck && !m.Groups[groupDeck].OK {
				t.Fatalf("group = %+v", m.Groups[groupDeck])
			}
			b, _ := os.ReadFile(h.srv.dir("out", "slides.json")) // not over HTTP: the macOS sandbox cuts sendfile bodies at 512 bytes
			var sj slidesJSON
			if err := json.Unmarshal(b, &sj); err != nil || len(sj.Timing) != c.timingEntries {
				t.Fatalf("slides.json = %s (%v), want %d timing entries", b, err, c.timingEntries)
			}
		})
	}
}

func TestAFilteredPDFExportThatFailsIsRetriedWithTheDefaultFilter(t *testing.T) {
	tools := newFakeTools(1)
	tools.failMatch = "writer_pdf_Export"
	h := newHarness(t, tools)
	h.post("j1", "docx", mkZip([2]string{"word/document.xml", "<w:document/>"}))
	h.mustSucceed(h.wait())
	calls := tools.called("soffice")
	if len(calls) != 2 || !contains(calls[1].args, "pdf") {
		t.Fatalf("soffice calls = %+v", calls)
	}
}

func TestEveryPDFExportTurnsFormFieldsOff(t *testing.T) {
	const off = `:{"ExportFormFields":{"type":"boolean","value":"false"}}`
	for _, c := range []struct{ kind, ext, filter string }{
		{kindDeck, "pptx", "impress_pdf_Export"},
		{kindDoc, "docx", "writer_pdf_Export"},
		{kindSheet, "xlsx", "calc_pdf_Export"},
		{kindText, "csv", "calc_pdf_Export"},
		{kindText, "md", "writer_pdf_Export"},
		{kindText, "txt", "writer_pdf_Export"},
	} {
		if got, want := pdfFormat(c.kind, c.ext), "pdf:"+c.filter+off; got != want {
			t.Errorf(".%s: got %s, want %s", c.ext, got, want)
		}
	}
	tools := newFakeTools(1)
	h := newHarness(t, tools)
	h.post("j1", "docx", mkZip([2]string{"word/document.xml", "<w:document/>"}))
	h.mustSucceed(h.wait())
	if args := tools.called("soffice")[0].args; !contains(args, "pdf:writer_pdf_Export"+off) {
		t.Fatalf("soffice args = %v", args)
	}
}

// deckOut is a valid one-page deck output tree with a deck.pptx holding the given parts.
func deckOut(t *testing.T, parts ...[2]string) string {
	t.Helper()
	dir := goodDeckOut(t, 1, defaultWidths)
	put(t, dir, deckPath, mkZip(parts...))
	return dir
}

var presentationPart = [2]string{"ppt/presentation.xml", "<p:presentation/>"}

func deckWantWithLimits() expectation {
	w := deckWant(1)
	w.limits = Limits{MaxUnpacked: 1 << 30, MaxEntries: 100}
	return w
}

func TestValidateDeckPptx(t *testing.T) {
	files, groups, err := validateOutputs(deckOut(t, presentationPart), deckWantWithLimits())
	if err != nil || !groups[groupDeck].OK || !slices.Contains(paths(files), deckPath) {
		t.Fatalf("a good deck was refused: %v %+v %v", err, groups, paths(files))
	}
	for _, c := range []struct {
		name  string
		parts [][2]string
	}{
		{"a vba project", [][2]string{presentationPart, {"ppt/vbaProject.bin", "x"}}},
		{"an activex control", [][2]string{presentationPart, {"ppt/activeX/activeX1.xml", "x"}}},
		{"an ole object", [][2]string{presentationPart, {"ppt/embeddings/oleObject1.bin", "x"}}},
		{"a macro-enabled content type", [][2]string{presentationPart, {"[Content_Types].xml", `<Override ContentType="application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml"/>`}}},
		{"no presentation part", [][2]string{{"ppt/slides/slide1.xml", "<p:sld/>"}}},
		{"an embedded workbook", [][2]string{presentationPart, {"ppt/embeddings/Microsoft_Excel_Sheet1.xlsx", "x"}}},
		{"a macro-enabled package by name", [][2]string{presentationPart, {"ppt/media/a.docm", "x"}}},
		{"a relationship to outside the file", [][2]string{presentationPart, {"ppt/slides/_rels/slide1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="x" Target="https://a.example/" TargetMode="External"/></Relationships>`}}},
		{"more entries than the limit", append([][2]string{presentationPart}, slices.Repeat([][2]string{{"ppt/media/a.png", "x"}}, 100)...)},
	} {
		files, groups, err := validateOutputs(deckOut(t, c.parts...), deckWantWithLimits())
		if err != nil || groups[groupDeck].OK || !groups[groupSlides].OK || slices.Contains(paths(files), deckPath) {
			t.Errorf("%s: err %v, groups %+v, files %v", c.name, err, groups, paths(files))
		}
	}
}

func TestValidateDeckPptxNeedsItsSlidesAndItsKind(t *testing.T) {
	dir := deckOut(t, presentationPart)
	if err := os.Remove(filepath.Join(dir, "s", "1", "480.webp")); err != nil {
		t.Fatal(err)
	}
	files, groups, err := validateOutputs(dir, deckWantWithLimits())
	if err != nil || groups[groupSlides].OK || groups[groupDeck].OK || slices.Contains(paths(files), deckPath) {
		t.Errorf("a deck without its pages was kept: %v %+v", err, groups)
	}

	dir = deckOut(t, presentationPart)
	if err := os.Truncate(filepath.Join(dir, deckPath), maxDeckBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, groups, err := validateOutputs(dir, deckWantWithLimits()); err != nil || groups[groupDeck].OK || !groups[groupSlides].OK {
		t.Errorf("an oversize deck was kept: %v %+v", err, groups)
	}

	w := deckWantWithLimits()
	w.kind = kindDoc
	if _, _, err := validateOutputs(deckOut(t, presentationPart), w); !errors.Is(err, errInvalid) {
		t.Errorf("a deck.pptx beside a document passed: %v", err)
	}
}

func TestValidateSlidesTimingIsBounded(t *testing.T) {
	pages := []PageDim{{N: 1, W: 3840, H: 2160}}
	write := func(dir string, timing []SlideTiming) {
		put(t, dir, "slides.json", mustJSON(t, slidesJSON{V: 1, Widths: defaultWidths, Pages: pages, Timing: timing}))
	}
	dir := goodDeckOut(t, 1, defaultWidths)
	write(dir, []SlideTiming{{Hidden: true}, {Clicks: 3, Auto: true}})
	if _, groups, err := validateOutputs(dir, deckWant(1)); err != nil || !groups[groupSlides].OK {
		t.Fatalf("good timing refused: %v %+v", err, groups)
	}
	write(dir, []SlideTiming{{Clicks: maxSlideClicks + 1}})
	if _, groups, err := validateOutputs(dir, deckWant(1)); err != nil || groups[groupSlides].OK {
		t.Fatalf("too many clicks passed: %v %+v", err, groups)
	}
	write(dir, make([]SlideTiming, maxTimingSlides+1))
	if _, groups, err := validateOutputs(dir, deckWant(1)); err != nil || groups[groupSlides].OK {
		t.Fatalf("too many slides passed: %v %+v", err, groups)
	}
}
