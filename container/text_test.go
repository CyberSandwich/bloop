package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMarkdownHTMLNeverPassesRawHTMLOrFetchesImages(t *testing.T) {
	src := "# Title\n\n" +
		"<script>alert(1)</script>\n\n" +
		"<img src=\"http://127.0.0.1:8099/raw\">\n\n" +
		"![alt words](http://127.0.0.1:8099/md.png)\n\n" +
		"![local](../../etc/hostname)\n\n" +
		"[js](javascript:alert(1)) [file](file:///etc/passwd) [ok](https://example.com/a)\n\n" +
		"| a | b |\n|---|---|\n| 1 | 2 |\n"
	out, err := markdownHTML([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	html := string(out)
	for _, bad := range []string{"<script", "<img", "127.0.0.1", "etc/hostname", "javascript:", "file:"} {
		if strings.Contains(html, bad) {
			t.Errorf("html contains %q:\n%s", bad, html)
		}
	}
	for _, want := range []string{"<h1", "Title", "alt words", "local", `href="https://example.com/a"`, "<table"} {
		if !strings.Contains(html, want) {
			t.Errorf("html lacks %q:\n%s", want, html)
		}
	}
}

func TestMarkdownImageInsideALinkKeepsTheLinkText(t *testing.T) {
	out, err := markdownHTML([]byte("[![logo](http://127.0.0.1/x.png)](https://example.com)\n"))
	if err != nil {
		t.Fatal(err)
	}
	if html := string(out); !strings.Contains(html, `<a href="https://example.com">logo</a>`) {
		t.Errorf("html = %s", html)
	}
}

func TestMagicOKText(t *testing.T) {
	for _, c := range []struct {
		ext  string
		head []byte
		ok   bool
	}{
		{"txt", []byte("hello\nworld\n"), true},
		{"txt", []byte{0xFF, 0xFE, 'h', 0}, true}, // UTF-16 LE with a byte-order mark
		{"txt", []byte{0xFE, 0xFF, 0, 'h'}, true},
		{"txt", []byte("PK\x03\x04\x14\x00"), false},
		{"csv", []byte("a,b\n1,2\n"), true},
		{"csv", []byte{0xFF, 0xFE, 'a', 0}, false}, // the filter reads UTF-8 only
		{"csv", []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0}, false},
		{"md", []byte("# hi\n"), true},
		{"md", []byte{0xFF, 0xFE, '#', 0}, false}, // goldmark reads UTF-8 only
	} {
		if got := magicOK(c.ext, c.head); got != c.ok {
			t.Errorf("magicOK(%q, %q) = %v, want %v", c.ext, c.head, got, c.ok)
		}
	}
}

// Every kind that is a document makes the same page outputs, so the library has a page-1 thumbnail.
func TestEveryDocumentKindProducesPagesAndAPageOneThumbnail(t *testing.T) {
	for _, c := range []struct {
		ext, kind string
		body      []byte
	}{
		{"pptx", kindDeck, deckWithNotes()},
		{"rtf", kindDoc, []byte(`{\rtf1 hello}`)},
		{"ods", kindSheet, mkZip([2]string{"content.xml", "<office:document-content/>"})},
		{"pdf", kindPDF, fakePDF},
		{"txt", kindText, []byte("plain words\n")},
		{"csv", kindText, []byte("a,b\n1,2\n")},
		{"md", kindText, []byte("# Heading\n\nbody\n")},
	} {
		t.Run(c.ext, func(t *testing.T) {
			h := newHarness(t, newFakeTools(2))
			h.post("j1", c.ext, c.body)
			m := h.mustSucceed(h.wait())
			if m.Kind != c.kind {
				t.Errorf("kind = %q, want %q", m.Kind, c.kind)
			}
			for _, p := range []string{"doc.pdf", "slides.json", "notes.json", "meta.json", "t.webp", "s/1/480.webp", "s/2/3840.webp"} {
				if !m.has(p) {
					t.Errorf("manifest lacks %s", p)
				}
			}
			if !m.Groups[groupSlides].OK || !m.Groups[groupPDF].OK {
				t.Errorf("groups = %+v", m.Groups)
			}
		})
	}
}

func TestTextImportFilterIsPinnedPerExtension(t *testing.T) {
	for ext, want := range map[string]string{
		"txt": "--infilter=Text",
		"csv": "--infilter=Text - txt - csv (StarCalc):44,34,76,1,,0,false,false,false,false,false,,false",
		"md":  "--infilter=HTML (StarWriter)",
	} {
		t.Run(ext, func(t *testing.T) {
			tools := newFakeTools(1)
			h := newHarness(t, tools)
			h.post("j1", ext, []byte("# x\n"))
			h.mustSucceed(h.wait())
			calls := tools.called("soffice")
			if len(calls) != 1 {
				t.Fatalf("%d soffice calls", len(calls))
			}
			var got string
			for _, a := range calls[0].args {
				if strings.HasPrefix(a, "--infilter=") {
					got = a
				}
			}
			if got != want {
				t.Errorf("infilter arg %q, want %q", got, want)
			}
		})
	}
}

func TestMarkdownIsConvertedToHTMLBeforeLibreOfficeSeesIt(t *testing.T) {
	tools := newFakeTools(1)
	h := newHarness(t, tools)
	h.post("j1", "md", []byte("# Heading\n\n<script>x</script>\n"))
	h.mustSucceed(h.wait())
	calls := tools.called("soffice")
	in := calls[0].args[len(calls[0].args)-1]
	if filepath.Ext(in) != ".html" {
		t.Fatalf("soffice was given %s", in)
	}
	b, err := os.ReadFile(in)
	if err != nil {
		t.Fatal(err)
	}
	if html := string(b); !strings.Contains(html, "<h1") || strings.Contains(html, "<script") {
		t.Errorf("html = %s", html)
	}
}

func TestTextOverTheCapIsRefusedBeforeLibreOffice(t *testing.T) {
	for _, ext := range []string{"txt", "csv", "md"} {
		t.Run(ext, func(t *testing.T) {
			tools := newFakeTools(1)
			h := newHarness(t, tools)
			h.srv.cfg.MaxText = 16
			h.post("j1", ext, []byte(strings.Repeat("a", 17)))
			h.mustFail(h.wait(), errTooLarge)
			if len(tools.called("soffice")) != 0 {
				t.Fatal("an oversized text reached LibreOffice")
			}
		})
	}
}

func TestTextAtTheCapIsConverted(t *testing.T) {
	h := newHarness(t, newFakeTools(1))
	h.srv.cfg.MaxText = 16
	h.post("j1", "txt", []byte(strings.Repeat("a", 16)))
	h.mustSucceed(h.wait())
}

func TestBinaryNamedTxtIsBadMagic(t *testing.T) {
	tools := newFakeTools(1)
	h := newHarness(t, tools)
	h.post("j1", "txt", mkZip([2]string{"word/document.xml", "<w:document/>"}))
	h.mustFail(h.wait(), errBadMagic)
	if len(tools.called("soffice")) != 0 {
		t.Fatal("a zip named txt reached LibreOffice")
	}
}

func TestTextTimeoutFailsTheJob(t *testing.T) {
	tools := newFakeTools(1)
	tools.blockOn = "soffice"
	h := newHarness(t, tools)
	h.srv.cfg.Timeouts["convert"] = 200_000_000 // 200 ms
	h.post("j1", "md", []byte("# slow\n"))
	h.mustFail(h.wait(), errTimeout)
}
