package main

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"regexp"
	"strings"
)

const (
	nsDraw = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
	nsAnim = "urn:oasis:names:tc:opendocument:xmlns:animation:1.0"
	nsPres = "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"
)

// checkDeck refuses a pptx that holds code or an embedded object, that does not unpack within the
// limits, or that is not a presentation. The player runs it on a screen, so it is never trusted.
func checkDeck(path string, lim Limits) error {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	defer zr.Close()
	if err := verifyArchive(&zr.Reader, lim); err != nil {
		return err
	}
	pres := false
	for _, f := range zr.File {
		name := strings.ToLower(f.Name)
		switch {
		case name == "ppt/presentation.xml":
			pres = true
		case strings.Contains(name, "vbaproject"), strings.HasPrefix(name, "ppt/activex/"),
			strings.HasPrefix(name, "ppt/embeddings/"), strings.HasSuffix(name, ".bin"),
			strings.Contains(name, "oleobject"), macroExt.MatchString(name):
			return fmt.Errorf("deck holds %s", f.Name)
		}
	}
	if !pres {
		return errors.New("deck has no presentation part")
	}
	p := newPkg(&zr.Reader, lim.MaxUnpacked)
	if ct, _ := p.part("[Content_Types].xml"); bytes.Contains(bytes.ToLower(ct), []byte("macroenabled")) {
		return errors.New("deck is macro-enabled")
	}
	for _, f := range zr.File {
		if !strings.HasSuffix(strings.ToLower(f.Name), ".rels") {
			continue
		}
		b, ok := p.part(f.Name)
		if !ok {
			return fmt.Errorf("deck: %s cannot be read", f.Name)
		}
		if externalRel.Match(b) {
			return fmt.Errorf("deck: %s links outside the file", f.Name)
		}
	}
	return nil
}

var (
	// macroExt: any macro-enabled Office package name, wherever it sits.
	macroExt = regexp.MustCompile(`\.(?:docm|dotm|xlsm|xltm|xlam|pptm|potm|ppsm|ppam|sldm)$`)
	// externalRel: a relationship whose target is outside the package (a link, a remote picture).
	externalRel = regexp.MustCompile(`(?i)targetmode\s*=\s*["']external["']`)
)

var errNoLossCheck = errors.New("no loss check for this format")

// originalClicks counts, per slide of the original, its main sequence's on-click groups. Only odp
// has a plain-XML timeline to count; a binary ppt or pps has none here, so its deck stays on images.
func originalClicks(ext, path string, lim Limits) ([]int, error) {
	if ext != "odp" {
		return nil, errNoLossCheck
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	content, ok := newPkg(&zr.Reader, lim.MaxUnpacked).part("content.xml")
	if !ok {
		return nil, errors.New("odp has no readable content.xml")
	}
	return odpClicks(content)
}

// odpClicks reads content.xml: one count per draw:page, each the on-click effects inside that page's
// main-sequence. Effects in an interactive sequence are not slide clicks.
func odpClicks(content []byte) ([]int, error) {
	d := xml.NewDecoder(bytes.NewReader(content))
	var out []int
	depth, pageDepth, mainDepth := 0, 0, 0
	for {
		tok, err := d.Token()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		switch el := tok.(type) {
		case xml.StartElement:
			depth++
			switch {
			case el.Name.Space == nsDraw && el.Name.Local == "page" && pageDepth == 0:
				pageDepth = depth
				out = append(out, 0)
			case pageDepth > 0 && el.Name.Space == nsAnim:
				switch nodeType(el) {
				case "main-sequence":
					if mainDepth == 0 {
						mainDepth = depth
					}
				case "on-click":
					if mainDepth > 0 {
						out[len(out)-1]++
					}
				}
			}
		case xml.EndElement:
			if depth == mainDepth {
				mainDepth = 0
			}
			if depth == pageDepth {
				pageDepth = 0
			}
			depth--
		}
	}
}

func nodeType(el xml.StartElement) string {
	for _, a := range el.Attr {
		if a.Name.Space == nsPres && a.Name.Local == "node-type" {
			return a.Value
		}
	}
	return ""
}

// sameClicks reports whether the re-export kept every slide and each slide's click groups, and
// carries no sequence the player cannot step.
func sameClicks(original []int, exported []SlideTiming) bool {
	if len(original) != len(exported) {
		return false
	}
	for i, n := range original {
		if exported[i].Clicks != n || exported[i].Triggers {
			return false
		}
	}
	return true
}

// keepDeck moves the pptx LibreOffice re-exported to out/deck.pptx when the deck has motion and the
// re-export is shown to have lost no click group. Any doubt leaves the deck on images: it reports
// false and the job goes on.
func (s *Server) keepDeck(ext, original, reexport string, an Analysis) bool {
	if !an.Motion {
		return false
	}
	clicks, err := originalClicks(ext, original, s.cfg.Limits)
	if err != nil {
		log.Printf("deck: .%s stays on images: %v", ext, err)
		return false
	}
	if !sameClicks(clicks, an.Timing) {
		log.Printf("deck: the re-export of this .%s changed its click groups", ext)
		return false
	}
	if err := os.Rename(reexport, s.dir("out", deckPath)); err != nil {
		log.Printf("deck: %v", err)
		return false
	}
	return true
}
