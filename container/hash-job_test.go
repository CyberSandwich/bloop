package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf16"
)

func (h *harness) startHash(ext string, body []byte, hashes, text bool) int {
	h.t.Helper()
	if res := h.do("PUT", "/job/input/0", body); res.StatusCode != 200 {
		h.t.Fatalf("chunk: %d", res.StatusCode)
	}
	req := hashRequest{startRequest{JobID: "run_1", Ext: ext, Size: int64(len(body)), SHA256: sum(body), Chunks: 1}, hashes, text}
	return h.do("POST", "/hash/start", mustJSON(h.t, req)).StatusCode
}

func (h *harness) hashResult() hashResult {
	h.t.Helper()
	code, b, _ := h.get("/hash/result")
	var r hashResult
	if err := json.Unmarshal(b, &r); code != 200 || err != nil {
		h.t.Fatalf("result: %d %s", code, b)
	}
	return r
}

func realHarness(t *testing.T) *harness {
	h := newHarness(t, newFakeTools(1))
	h.srv.run = realServer(t).run
	return h
}

func readFixture(t *testing.T, into any) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("fixtures", "hash-job.json"))
	if err != nil {
		t.Skipf("NOT PROVEN HERE, the image build has no fixtures: %v", err)
	}
	if err := json.Unmarshal(b, into); err != nil {
		t.Fatal(err)
	}
}

// The fixture's hashes are those of these pictures. To make them anew, copy what a failure prints.
func TestFixtureHashesAreOfPicturesDrawnHere(t *testing.T) {
	var f struct{ Document, Picture struct{ Result hashResult } }
	readFixture(t, &f)
	flat := image.NewRGBA(image.Rect(0, 0, 1024, 576))
	same := made(84, 512, 512) // the same over its diagonal
	for y := range 512 {
		for x := range y {
			same.SetRGBA(x, y, same.RGBAAt(y, x))
		}
	}
	doc, file := f.Document.Result.Check, f.Picture.Result.Check
	for name, c := range map[string]struct{ got, want []pictureHash }{
		"pages": {doc.Pages, []pictureHash{
			hashPPM(t, made(81, 1024, 576)).upright(), hashPPM(t, made(82, 1024, 576)).upright(), hashPPM(t, flat).upright(),
		}},
		"pictures":     {doc.Pictures.Hashes, []pictureHash{hashPPM(t, made(83, 640, 480)), hashPPM(t, same)}},
		"picture file": {file.Pages, []pictureHash{hashPPM(t, made(85, 1920, 1080))}},
	} {
		if !reflect.DeepEqual(c.got, c.want) {
			t.Errorf("%s: want %s", name, mustJSON(t, c.want))
		}
	}
}

// The Worker's test reads the same file.
func TestHashMessagesMatchTheSharedFixture(t *testing.T) {
	var f map[string]json.RawMessage
	readFixture(t, &f)
	same := func(name string, raw json.RawMessage, into any) {
		t.Helper()
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(into); err != nil {
			t.Errorf("%s: %v", name, err)
			return
		}
		var want, got any
		json.Unmarshal(raw, &want)
		json.Unmarshal(mustJSON(t, into), &got)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: written as %v, the fixture says %v", name, got, want)
		}
	}
	for _, name := range []string{"document", "picture"} {
		var c struct{ Start, Result json.RawMessage }
		if err := json.Unmarshal(f[name], &c); err != nil {
			t.Fatal(err)
		}
		same(name+" start", c.Start, &hashRequest{})
		same(name+" result", c.Result, &hashResult{})
	}
	same("nothingMade", f["nothingMade"], &hashResult{})
	h := newHarness(t, newFakeTools(1))
	if code, b, _ := h.get("/hash"); code != 200 || strings.TrimSpace(string(b)) != `{"v":1}` {
		t.Errorf("GET /hash = %d %s", code, b)
	}
}

func TestHashJobEndToEnd(t *testing.T) {
	h := realHarness(t)
	var d pdfDoc
	d.picture("P", made(71, 500, 400), "")
	font := d.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	d.names = append(d.names, fmt.Sprintf("/Font|/F %d 0 R", font))
	d.pages = []string{
		"BT /F 24 Tf 60 480 Td (Hello slide one) Tj ET\n" + drawAt("P", 100, 60, 400, 320),
		drawAt("P", 0, 0, 960, 540),
		"BT /F 24 Tf 60 480 Td (Third) Tj ET\n",
	}
	body, err := os.ReadFile(finished(t, h.srv, d.write(t)))
	if err != nil {
		t.Fatal(err)
	}
	if code, _, _ := h.get("/hash/result"); code != 409 {
		t.Errorf("result before the start: %d", code)
	}
	if code := h.startHash("pdf", body, true, true); code != 202 {
		t.Fatalf("start: %d", code)
	}
	if st := h.wait(); st.State != stateDone {
		t.Fatalf("status = %+v", st)
	}
	r := h.hashResult()
	if r.JobID != "run_1" || r.Check == nil || len(r.Check.Pages) != 3 || len(r.Check.Pages[1].Turned) != 0 || r.Check.Pictures.Hashed != 1 || r.Check.Pictures.Skipped != 0 {
		t.Errorf("check = %+v", r.Check)
	}
	want := []pageText{{1, "Hello slide one", false}, {3, "Third", false}}
	if r.Text == nil || !reflect.DeepEqual(r.Text.Pages, want) {
		t.Errorf("text = %+v, want %+v", r.Text, want)
	}
	if code, _, _ := h.get("/out/doc.pdf"); code != 409 {
		t.Errorf("a hash job published a file: %d", code)
	}
	if code := h.do("POST", "/job/start", mustJSON(t, startRequest{JobID: "j", Ext: "pdf", Size: 1, SHA256: sum(nil), Chunks: 1})).StatusCode; code != 409 {
		t.Errorf("a second job in one container: %d", code)
	}
}

func TestHashJobOfAPicture(t *testing.T) {
	img := made(72, 1920, 1080)
	var b bytes.Buffer
	jpeg.Encode(&b, img, nil)
	h := newHarness(t, newFakeTools(1))
	h.startHash("jpg", b.Bytes(), true, false)
	if st := h.wait(); st.State != stateDone {
		t.Fatalf("status = %+v", st)
	}
	r := h.hashResult()
	if r.Text != nil || r.Check == nil || len(r.Check.Pages) != 1 || r.Check.Pictures.Found != 0 || len(r.Check.Pages[0].Turned) != 7 || distance(t, r.Check.Pages[0].Hash, hashPPM(t, img).Hash) > pdqSame {
		t.Errorf("result = %+v", r)
	}

	h = newHarness(t, newFakeTools(1))
	h.startHash("jpg", b.Bytes()[:b.Len()/2], true, false)
	h.mustFail(h.wait(), errBadMedia)
}

func TestOnePartNeverFailsTheOther(t *testing.T) {
	var d pdfDoc
	d.pages = []string{"100 100 300 200 re f\n"}
	for tool, want := range map[string][2]bool{"pdftotext": {true, false}, "pdftoppm": {false, true}, "pdfimages": {false, true}} {
		h := realHarness(t)
		body, _ := os.ReadFile(finished(t, h.srv, d.write(t)))
		real := h.srv.run
		h.srv.run = func(ctx context.Context, spec cmdSpec) ([]byte, error) {
			if spec.name == tool {
				return nil, fmt.Errorf("%s: exit status 1", tool)
			}
			return real(ctx, spec)
		}
		h.startHash("pdf", body, true, true)
		if st := h.wait(); st.State != stateDone {
			t.Fatalf("%s: status = %+v", tool, st)
		}
		if r := h.hashResult(); (r.Check != nil) != want[0] || (r.Text != nil) != want[1] {
			t.Errorf("without %s: check %v, text %v", tool, r.Check, r.Text)
		}
	}
}

func TestHashStartRefuses(t *testing.T) {
	h := newHarness(t, newFakeTools(1))
	for name, c := range map[string]struct {
		ext          string
		hashes, text bool
		code         int
	}{
		"nothing to make": {"pdf", false, false, 400},
		"a deck":          {"pptx", true, false, 415},
		"a png":           {"png", true, false, 415},
	} {
		if code := h.startHash(c.ext, fakePDF, c.hashes, c.text); code != c.code {
			t.Errorf("%s: %d, want %d", name, code, c.code)
		}
	}
	req := hashRequest{startRequest{JobID: "run_1", Ext: "pdf", Size: 1, SHA256: sum(nil), Chunks: 1}, true, false}
	if code := h.do("POST", "/job/start", mustJSON(t, req)).StatusCode; code != 400 {
		t.Errorf("a conversion took the hash job's fields: %d", code)
	}
}

func TestAFileNothingCanBeMadeOfFails(t *testing.T) {
	h := realHarness(t)
	h.startHash("pdf", []byte("%PDF-1.7\nnot a document\n"), true, true)
	h.mustFail(h.wait(), errConvertFailed)

	h = newHarness(t, newFakeTools(301))
	h.startHash("pdf", fakePDF, true, true)
	h.mustFail(h.wait(), errConvertFailed)

	tools := newFakeTools(1)
	tools.blockOn = "pdfinfo"
	h = newHarness(t, tools)
	h.srv.cfg.Timeouts["hash"] = 50 * time.Millisecond
	h.startHash("pdf", fakePDF, true, true)
	h.mustFail(h.wait(), errTimeout)
}

func TestSplitText(t *testing.T) {
	long := strings.Repeat("a", maxPageText)
	for name, c := range map[string]struct {
		in    string
		pages int
		want  []pageText
	}{
		"empty pages are left out":     {"\f \n\f two \n\f", 3, []pageText{{3, "two", false}}},
		"controls go, line breaks not": {"\x00a\x1b[1m\r\nb\tc\x7f\f", 1, []pageText{{1, "a[1m\nbc", false}}},
		"exactly full":                 {long + "\n\n\f", 1, []pageText{{1, long, false}}},
		"one more":                     {long + "\nb\f", 1, []pageText{{1, long, true}}},
		"never half a pair":            {long[1:] + "\U0001F600b\f", 1, []pageText{{1, long[1:], true}}},
		"broken UTF-8":                 {"a\xffb\f", 1, []pageText{{1, "a\uFFFDb", false}}},
	} {
		got, err := splitText(strings.NewReader(c.in), c.pages)
		if err != nil || !reflect.DeepEqual(got.Pages, c.want) {
			t.Errorf("%s: %+v, %v", name, got, err)
		}
	}
	for name, in := range map[string]string{"a page short": "a\f", "a form feed in the words": "a\fb\fc\f", "no end": "a\fb"} {
		if got, err := splitText(strings.NewReader(in), 2); err == nil {
			t.Errorf("%s: %+v", name, got)
		}
	}
	got, err := splitText(strings.NewReader(strings.Repeat(long+"\f", 101)+"\f"), 102)
	if err != nil || len(got.Pages) != 101 || !got.Pages[100].Cut || got.Pages[100].Text != "" || got.Pages[99].Cut {
		t.Fatalf("past the file's limit: %d pages, %v", len(got.Pages), err)
	}
	units := 0
	for _, p := range got.Pages {
		units += len(utf16.Encode([]rune(p.Text)))
	}
	if units != maxFileText {
		t.Errorf("%d units, want %d", units, maxFileText)
	}
}
