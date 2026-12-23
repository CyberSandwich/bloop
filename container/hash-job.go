package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"unicode"
)

// The hash job reads a finished file, a conversion's doc.pdf or i/1920.jpg, and makes what a public page needs of it: the
// hashes and, when asked, the pages' words. It converts nothing and lists nothing under /out.

const (
	maxPageText = 4_000   // UTF-16 units, as the reader counts
	maxFileText = 400_000 // all pages together
)

// hashRequest is the body of POST /hash/start: a job's start and what to make.
type hashRequest struct {
	startRequest
	Hashes bool `json:"hashes"`
	Text   bool `json:"text"`
}

// hashResult is the body of GET /hash/result. A part that was not asked for, or could not be made, is null.
type hashResult struct {
	V     int        `json:"v"`
	JobID string     `json:"jobId"`
	Check *checkJSON `json:"check"`
	Text  *textJSON  `json:"text"`
}

// textJSON is text.json: the words of each page that has any.
type textJSON struct {
	V     int        `json:"v"`
	Pages []pageText `json:"pages"`
}

// pageText is one page's words. Cut says it had more.
type pageText struct {
	N    int    `json:"n"`
	Text string `json:"text"`
	Cut  bool   `json:"cut"`
}

func (s *Server) handleHashStart(w http.ResponseWriter, r *http.Request) {
	var req hashRequest
	if !readStart(w, r, &req) {
		return
	}
	if !req.Hashes && !req.Text {
		apiError(w, http.StatusBadRequest, "bad_start")
		return
	}
	if req.Ext != "pdf" && req.Ext != "jpg" {
		apiError(w, http.StatusUnsupportedMediaType, "unsupported_ext")
		return
	}
	s.start(w, req.startRequest, "hash", func(job jobInfo) { s.processHash(job, req.Hashes, req.Text) })
}

func (s *Server) handleHashResult(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	res := s.hashes
	s.mu.Unlock()
	if res == nil {
		apiError(w, http.StatusConflict, "not_ready")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// processHash runs a hash job to its end, as process does a conversion.
func (s *Server) processHash(job jobInfo, hashes, text bool) {
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.Timeouts["hash"])
	defer cancel()
	res, err := s.hashJob(ctx, job, hashes, text)
	if err != nil {
		log.Printf("hash job %s (%s): failed: %v", job.id, job.ext, err)
		code := codeOf(err)
		if ctx.Err() != nil {
			code = errTimeout
		}
		s.fail(code)
		return
	}
	log.Printf("hash job %s (%s): done", job.id, job.ext)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hashes = res
	s.status = Status{State: stateDone, Stage: "done", Pct: 100, Ready: []string{}}
}

// hashJob makes each part on its own: one that fails is left out and logged. The error is for a file nothing can be made of.
func (s *Server) hashJob(ctx context.Context, job jobInfo, hashes, text bool) (*hashResult, error) {
	for _, d := range []string{"scratch", "home"} {
		if err := os.MkdirAll(s.dir(d), 0o700); err != nil {
			return nil, failed(errInternal, err)
		}
	}
	in := inputPath(s.cfg, job.ext)
	res := &hashResult{V: 1, JobID: job.id}
	if job.ext == "jpg" {
		if text {
			res.Text = &textJSON{V: 1, Pages: []pageText{}}
		}
		if hashes {
			h, err := hashJPEG(in, s.cfg.MaxImagePx)
			if err != nil {
				return nil, failed(errBadMedia, err)
			}
			res.Check = &checkJSON{V: 1, Pages: []pictureHash{h}, Pictures: pictureHashes{Hashes: []pictureHash{}}}
		}
		return res, nil
	}

	info, err := s.tool(ctx, "pdfinfo", in)
	if err != nil {
		return nil, convertErr(err)
	}
	pages := pdfPageCount(info)
	if pages < 1 || pages > s.cfg.MaxPages {
		return nil, failed(errConvertFailed, fmt.Errorf("%d pages, at most %d can be covered", pages, s.cfg.MaxPages))
	}
	if text {
		if res.Text, err = s.pagesText(ctx, in, pages); err != nil {
			log.Printf("hash job %s: no text: %v", job.id, err)
		}
	}
	if hashes {
		if res.Check, err = s.hashPDF(ctx, in, pages); err != nil {
			log.Printf("hash job %s: no hashes: %v", job.id, err)
		}
	}
	return res, nil
}

// hashPDF makes the whole of check.json for a finished PDF.
func (s *Server) hashPDF(ctx context.Context, pdf string, pages int) (*checkJSON, error) {
	drawn, err := s.hashPages(ctx, pdf, pages)
	if err != nil {
		return nil, err
	}
	s.set("hash", 50)
	pictures, err := s.hashPictures(ctx, pdf, pages)
	if err != nil {
		return nil, err
	}
	return &checkJSON{V: 1, Pages: drawn, Pictures: pictures}, nil
}

func (s *Server) pagesText(ctx context.Context, pdf string, pages int) (*textJSON, error) {
	path := s.dir("scratch", "text.txt")
	defer os.Remove(path)
	if _, err := s.tool(ctx, "pdftotext", "-enc", "UTF-8", "-f", "1", "-l", strconv.Itoa(pages), pdf, path); err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return splitText(f, pages)
}

// splitText reads pdftotext's output, in which a form feed ends every page. Another number of them than there are pages
// means one was in the words, so nothing says which page is which.
func splitText(in io.Reader, pages int) (*textJSON, error) {
	r := bufio.NewReader(in)
	out := &textJSON{V: 1, Pages: []pageText{}}
	total := 0
	for n := 1; n <= pages; n++ {
		page := pageText{N: n}
		var text strings.Builder
		units, limit := 0, min(maxPageText, maxFileText-total)
		for {
			c, _, err := r.ReadRune()
			if err != nil {
				return nil, fmt.Errorf("the text ends in page %d of %d: %w", n, pages, err)
			}
			if c == '\f' {
				break
			}
			if page.Cut || c != '\n' && unicode.IsControl(c) || units == 0 && unicode.IsSpace(c) {
				continue
			}
			size := 1
			if c > 0xFFFF {
				size = 2
			}
			if units+size > limit {
				page.Cut = !unicode.IsSpace(c)
				continue
			}
			text.WriteRune(c)
			units += size
		}
		page.Text = strings.TrimSpace(text.String())
		total += units
		if page.Text != "" || page.Cut {
			out.Pages = append(out.Pages, page)
		}
	}
	if _, _, err := r.ReadRune(); !errors.Is(err, io.EOF) {
		return nil, errors.New("more pages of text than pages")
	}
	return out, nil
}
