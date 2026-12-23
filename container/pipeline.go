package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// jobError carries the status code a failed job reports. The wrapped error goes to the log only.
type jobError struct {
	code string
	err  error
}

func (e *jobError) Error() string { return e.code + ": " + e.err.Error() }
func (e *jobError) Unwrap() error { return e.err }

func failed(code string, err error) error { return &jobError{code: code, err: err} }

func codeOf(err error) string {
	var je *jobError
	if errors.As(err, &je) {
		return je.code
	}
	if errors.Is(err, errInvalid) {
		return errOutputInvalid
	}
	return errInternal
}

// process runs the job to the end and records the result. It is the only writer of terminal state.
func (s *Server) process(job jobInfo) {
	err := s.pipeline(job)
	if err != nil {
		log.Printf("job %s (%s): failed: %v", job.id, job.ext, err)
		s.fail(codeOf(err))
		return
	}
	log.Printf("job %s (%s): done", job.id, job.ext)
}

// stage runs fn under the stage's own timeout.
func (s *Server) stage(name string, pct int, fn func(ctx context.Context) error) error {
	s.set(name, pct)
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.Timeouts[name])
	defer cancel()
	err := fn(ctx)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return failed(errTimeout, fmt.Errorf("stage %s: %w", name, ctx.Err()))
	}
	return err
}

func (s *Server) dir(parts ...string) string {
	return filepath.Join(append([]string{s.cfg.WorkDir}, parts...)...)
}

// env is the complete environment of every tool: nothing is inherited from the server.
func (s *Server) env(extra ...string) []string {
	return append([]string{
		"PATH=/usr/local/bin:/usr/bin:/bin",
		"HOME=" + s.dir("home"),
		"LANG=C.UTF-8",
		"TMPDIR=" + s.cfg.TmpDir,
		"XDG_CACHE_HOME=" + filepath.Join(s.cfg.TmpDir, ".cache"),
	}, extra...)
}

func (s *Server) tool(ctx context.Context, name string, args ...string) ([]byte, error) {
	return s.run(ctx, cmdSpec{name: name, args: args, env: s.env("VIPS_CONCURRENCY=1")})
}

func (s *Server) pipeline(job jobInfo) error {
	for _, d := range []string{"out", "scratch", "home"} {
		if err := os.MkdirAll(s.dir(d), 0o700); err != nil {
			return failed(errInternal, err)
		}
	}
	meta := metaJSON{V: 1, SHA256: job.sha256, Kind: job.kind, FontsMissing: []string{}}
	var err error
	switch job.kind {
	case kindVideo:
		err = s.videoJob(job, &meta)
	case kindImage:
		err = s.imageJob(job, &meta)
	default:
		err = s.documentJob(job, &meta)
	}
	if err != nil {
		return err
	}
	if err := writeJSONFile(s.dir("out", "meta.json"), meta); err != nil {
		return failed(errInternal, err)
	}
	want := expectation{kind: job.kind, widths: s.cfg.Widths, limits: s.cfg.Limits}
	if s.pages != nil {
		want.pages = s.pages.Rendered
	}
	files, groups, err := validateOutputs(s.dir("out"), want)
	if err != nil {
		return err // codeOf: an invalid tree is output_invalid, an unreadable one internal
	}
	s.finish(&Manifest{V: 1, JobID: job.id, Kind: job.kind, Pages: s.pages, Groups: groups, Files: files})
	return nil
}

func writeJSONFile(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o600)
}

func copyFile(dst, src string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// inspect checks the magic bytes and, for zip packages, the unpack limits; for OOXML it also
// reads notes, fonts, motion and media.
func (s *Server) inspect(ctx context.Context, job jobInfo, an *Analysis) error {
	path := inputPath(s.cfg, job.ext)
	f, err := os.Open(path)
	if err != nil {
		return failed(errInternal, err)
	}
	head := make([]byte, 4096)
	n, _ := io.ReadFull(f, head)
	f.Close()
	if !magicOK(job.ext, head[:n]) {
		return failed(errBadMagic, fmt.Errorf("%s does not look like a .%s", job.id, job.ext))
	}
	if job.kind == kindText {
		if fi, err := os.Stat(path); err != nil {
			return failed(errInternal, err)
		} else if fi.Size() > s.cfg.MaxText {
			return failed(errTooLarge, fmt.Errorf("%d bytes of text, cap %d", fi.Size(), s.cfg.MaxText))
		}
	}
	if !bytes.HasPrefix(head[:n], magicZip) {
		return nil
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		return failed(errBadArchive, err)
	}
	defer zr.Close()
	if err := verifyArchive(&zr.Reader, s.cfg.Limits); err != nil {
		if errors.Is(err, errBombSize) || strings.Contains(err.Error(), "too many entries") {
			return failed(errBomb, err)
		}
		return failed(errBadArchive, err)
	}
	if isOOXML(job.ext) {
		var err error
		*an, err = s.analyze(ctx, &zr.Reader)
		return err
	}
	return nil
}

// analyze runs analyzeOOXML under the unpack limit and the page cap; a package that inflates past
// the limit is a bomb, and ctx ending is the stage's timeout.
func (s *Server) analyze(ctx context.Context, zr *zip.Reader) (Analysis, error) {
	an, err := analyzeOOXML(ctx, newPkg(zr, s.cfg.Limits.MaxUnpacked), s.cfg.MaxPages)
	if errors.Is(err, errBombSize) {
		return an, failed(errBomb, err)
	}
	return an, err
}

func isOOXML(ext string) bool {
	switch ext {
	case "pptx", "ppsx", "docx", "xlsx":
		return true
	}
	return false
}

// needsPPTX: formats whose notes, fonts and motion we read from a pptx LibreOffice writes for us.
func needsPPTX(ext string) bool {
	switch ext {
	case "ppt", "pps", "odp":
		return true
	}
	return false
}

// missingFontNames lists the document's fonts that are neither installed nor drawn in pdf, LibreOffice's own output,
// from a copy the document carried. When fc-list fails it reports none: claiming every font missing would be wrong, and
// the error is in the log.
func (s *Server) missingFontNames(used []string, pdf string) []string {
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.Timeouts["inspect"])
	defer cancel()
	out, err := s.tool(ctx, "fc-list", ":", "family")
	if err != nil {
		log.Printf("fc-list: %v", err)
		return []string{}
	}
	missing := missingFonts(used, parseFcList(out))
	if len(missing) > 0 {
		drawn, err := s.tool(ctx, "pdffonts", pdf)
		if err != nil {
			log.Printf("pdffonts: %v", err)
		}
		missing = notDrawn(missing, drawn)
	}
	return capFonts(missing)
}

func (s *Server) documentJob(job jobInfo, meta *metaJSON) error {
	var an Analysis
	if err := s.stage("inspect", 2, func(ctx context.Context) error { return s.inspect(ctx, job, &an) }); err != nil {
		return err
	}
	orig := inputPath(s.cfg, job.ext)
	pdfPath := s.dir("out", "doc.pdf")
	if err := s.stage("convert", 5, func(ctx context.Context) error {
		// Every doc.pdf is rewritten by pdftocairo, the sanitizer: a PDF upload as is, an office
		// document after LibreOffice has made its PDF.
		src := orig
		if job.kind != kindPDF {
			src = s.dir("scratch", "lo.pdf")
			in, infilter := orig, textInFilter[job.ext]
			if job.ext == "md" {
				in = s.dir("scratch", "md.html")
				if err := markdownToHTMLFile(orig, in); err != nil {
					return failed(errConvertFailed, err)
				}
			}
			if err := s.soffice(ctx, in, pdfFormat(job.kind, job.ext), src, infilter); err != nil {
				if ctx.Err() != nil {
					return err
				}
				// The named filter belongs to one module: a file LibreOffice opens in another (a misnamed office
				// file) must not lose its conversion for it. The plain export may keep form fields; the scanner decides.
				log.Printf("job %s: %s export failed, retrying with the default filter: %v", job.id, pdfFormat(job.kind, job.ext), err)
				if err := s.soffice(ctx, in, "pdf", src, infilter); err != nil {
					return err
				}
			}
		}
		_, err := s.tool(ctx, "pdftocairo", "-pdf", src, pdfPath)
		return convertErr(err)
	}); err != nil {
		return err
	}
	keptDeck := false // deck.pptx is kept for the player
	if needsPPTX(job.ext) {
		pptxPath := s.dir("scratch", "notes.pptx")
		err := s.stage("convert", 25, func(ctx context.Context) error {
			if err := s.soffice(ctx, orig, "pptx", pptxPath, ""); err != nil {
				return err
			}
			zr, err := zip.OpenReader(pptxPath)
			if err != nil {
				return failed(errConvertFailed, err)
			}
			defer zr.Close()
			an, err = s.analyze(ctx, &zr.Reader)
			if err == nil {
				keptDeck = s.keepDeck(job.ext, orig, pptxPath, an)
			}
			return err
		})
		if err != nil {
			return err
		}
	}
	if len(an.Fonts) > 0 {
		meta.FontsMissing = s.missingFontNames(an.Fonts, s.dir("scratch", "lo.pdf"))
	}
	var pages []PageDim
	if err := s.stage("rasterize", 40, func(ctx context.Context) error {
		var err error
		pages, err = s.rasterize(ctx, pdfPath)
		return err
	}); err != nil {
		return err
	}
	notes := []Note{}
	for _, n := range an.Notes {
		if n.N <= len(pages) { // slides past the page cap are not rendered, so their notes have no page
			notes = append(notes, n)
		}
	}
	slides := slidesJSON{V: 1, Widths: s.cfg.Widths, Pages: pages, Motion: an.Motion, Media: an.Media}
	if job.kind == kindDeck && (isOOXML(job.ext) || keptDeck) {
		slides.Timing = an.Timing // a legacy deck is stepped only when its re-export is the deck that plays
	}
	for name, v := range map[string]any{"slides.json": slides, "notes.json": notesJSON{V: 1, Notes: notes}} {
		if err := writeJSONFile(s.dir("out", name), v); err != nil {
			return failed(errInternal, err)
		}
	}
	return nil
}

func convertErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return err
	}
	return failed(errConvertFailed, err)
}

// pdfFormat is the --convert-to value for a document's PDF: the type's own export filter with form
// export off. A form control becomes a PDF field whose actions (submit, JavaScript, a jump to another
// file) the upload scanner refuses, and nothing on a slide, page or sheet needs one.
func pdfFormat(kind, ext string) string {
	filter := "writer_pdf_Export"
	switch {
	case kind == kindDeck:
		filter = "impress_pdf_Export"
	case kind == kindSheet, ext == "csv":
		filter = "calc_pdf_Export"
	}
	return "pdf:" + filter + `:{"ExportFormFields":{"type":"boolean","value":"false"}}`
}

// soffice converts one file with a fresh profile whose macro security is locked down first.
// It never runs without the registry: a missing file fails the job. A non-empty infilter names the
// import filter; otherwise LibreOffice picks one from the file. format is a --convert-to value: the
// output extension, optionally followed by :filter:options.
func (s *Server) soffice(ctx context.Context, in, format, dst, infilter string) error {
	profile, err := os.MkdirTemp(s.dir("scratch"), "lo-")
	if err != nil {
		return failed(errInternal, err)
	}
	if err := os.MkdirAll(filepath.Join(profile, "user"), 0o700); err != nil {
		return failed(errInternal, err)
	}
	if err := copyFile(filepath.Join(profile, "user", "registrymodifications.xcu"), s.cfg.LORegistry); err != nil {
		return failed(errInternal, fmt.Errorf("macro security registry: %w", err))
	}
	outDir, err := os.MkdirTemp(s.dir("scratch"), "lo-out-")
	if err != nil {
		return failed(errInternal, err)
	}
	args := []string{
		"--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo", "--nofirststartwizard",
		"-env:UserInstallation=file://" + profile,
	}
	if infilter != "" {
		args = append(args, "--infilter="+infilter)
	}
	_, err = s.run(ctx, cmdSpec{
		name: "soffice",
		args: append(args, "--convert-to", format, "--outdir", outDir, in),
		env:  s.env("SAL_USE_VCLPLUGIN=svp"),
	})
	if err != nil {
		return convertErr(err)
	}
	ext, _, _ := strings.Cut(format, ":")
	produced := filepath.Join(outDir, strings.TrimSuffix(filepath.Base(in), filepath.Ext(in))+"."+ext)
	if err := os.Rename(produced, dst); err != nil {
		return failed(errConvertFailed, fmt.Errorf("soffice produced no .%s: %w", ext, err))
	}
	return nil
}

var (
	rePages    = regexp.MustCompile(`(?m)^Pages:\s+(\d+)`)
	rePageSize = regexp.MustCompile(`(?m)^Page\s+(\d+)\s+size:\s+([0-9.]+) x ([0-9.]+) pts`)
)

const (
	minAspect = 0.25 // width over height
	maxAspect = 8.0
)

// pdfPageCount and pageSizes read pdfinfo output.
func pdfPageCount(out []byte) int {
	m := rePages.FindSubmatch(out)
	if m == nil {
		return 0
	}
	n, _ := strconv.Atoi(string(m[1]))
	return n
}

func checkPageSizes(out []byte, pages int) error {
	seen := 0
	for _, m := range rePageSize.FindAllSubmatch(out, -1) {
		w, _ := strconv.ParseFloat(string(m[2]), 64)
		h, _ := strconv.ParseFloat(string(m[3]), 64)
		if w <= 0 || h <= 0 || w/h < minAspect || w/h > maxAspect {
			return failed(errBadPageSize, fmt.Errorf("page %s is %s x %s pts", m[1], m[2], m[3]))
		}
		seen++
	}
	if seen != pages {
		return failed(errConvertFailed, fmt.Errorf("pdfinfo listed %d page sizes for %d pages", seen, pages))
	}
	return nil
}

// rasterize renders the first MaxPages pages at every configured width, as WebP, and returns each
// page's size at the widest rendition. Page 1 is rendered alone first and published at once; the
// manifest records the true page count when the document is longer.
func (s *Server) rasterize(ctx context.Context, pdf string) ([]PageDim, error) {
	info, err := s.tool(ctx, "pdfinfo", pdf)
	if err != nil {
		return nil, convertErr(err)
	}
	total := pdfPageCount(info)
	if total < 1 {
		return nil, failed(errConvertFailed, errors.New("no pages"))
	}
	pages := min(total, s.cfg.MaxPages)
	s.pages = &PagesInfo{Total: total, Rendered: pages}
	sizes, err := s.tool(ctx, "pdfinfo", "-f", "1", "-l", strconv.Itoa(pages), pdf)
	if err != nil {
		return nil, convertErr(err)
	}
	if err := checkPageSizes(sizes, pages); err != nil {
		return nil, err
	}
	s.setPages(0, pages)
	if err := s.renderPage(ctx, pdf, 1); err != nil {
		return nil, err
	}
	if err := s.publishFirstPage(); err != nil {
		return nil, err
	}
	s.setPages(1, pages)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan int)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var first error
	done := 1
	for range min(s.cfg.Workers, pages-1) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := range jobs {
				if ctx.Err() != nil {
					continue
				}
				err := s.renderPage(ctx, pdf, n)
				mu.Lock()
				if err != nil && first == nil {
					first = err
					cancel()
				}
				done++
				// Under mu, so two workers cannot publish their counts out of order.
				s.set("rasterize", 40+55*done/pages)
				s.setPages(done, pages)
				mu.Unlock()
			}
		}()
	}
	for n := 2; n <= pages; n++ {
		jobs <- n
	}
	close(jobs)
	wg.Wait()
	if first != nil {
		return nil, first
	}
	dims := make([]PageDim, pages)
	for n := 1; n <= pages; n++ {
		f, err := os.Open(s.dir("out", "s", strconv.Itoa(n), strconv.Itoa(s.cfg.Widths[0])+".webp"))
		if err != nil {
			return nil, failed(errInternal, err)
		}
		hdr, _ := head(f, 64)
		f.Close()
		w, h, err := webpSize(hdr)
		if err != nil {
			return nil, failed(errOutputInvalid, err)
		}
		dims[n-1] = PageDim{N: n, W: w, H: h}
	}
	return dims, nil
}

// publishFirstPage makes page 1 and the thumbnail fetchable while the other pages render. A file
// that fails its check is not published; the final validation then withholds the whole group.
func (s *Server) publishFirstPage() error {
	widths := s.cfg.Widths
	out := s.dir("out")
	if err := copyFile(filepath.Join(out, "t.webp"), filepath.Join(out, "s", "1", strconv.Itoa(widths[len(widths)-1])+".webp")); err != nil {
		return failed(errInternal, err)
	}
	rels := []string{"t.webp"}
	for _, w := range widths {
		rels = append(rels, fmt.Sprintf("s/1/%d.webp", w))
	}
	var files []OutFile
	for _, rel := range rels {
		p := filepath.Join(out, filepath.FromSlash(rel))
		info, err := os.Stat(p)
		if err != nil {
			return failed(errInternal, err)
		}
		typ, _, _, err := checkFile(p, rel, info.Size(), widths)
		if err != nil {
			log.Printf("first page %s: %v", rel, err)
			return nil
		}
		sum, err := fileSHA256(p)
		if err != nil {
			return failed(errInternal, err)
		}
		files = append(files, OutFile{Path: rel, Size: info.Size(), SHA256: sum, Type: typ})
	}
	s.publish(files)
	return nil
}

// webpOpts: effort 2 halves the encode time of a 3840 px page for 1.5 percent more bytes.
const webpOpts = "[Q=80,effort=2]"

func (s *Server) renderPage(ctx context.Context, pdf string, n int) error {
	dir := s.dir("out", "s", strconv.Itoa(n))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return failed(errInternal, err)
	}
	widest := strconv.Itoa(s.cfg.Widths[0])
	base := s.dir("scratch", "p"+strconv.Itoa(n))
	// One uncompressed render (PPM: PNG's deflate cost more than the render itself), every width derived from it.
	ppm := base + ".ppm"
	defer os.Remove(ppm)
	if _, err := s.tool(ctx, "pdftoppm", "-f", strconv.Itoa(n), "-l", strconv.Itoa(n),
		"-scale-to-x", widest, "-scale-to-y", "-1", "-singlefile", pdf, base); err != nil {
		return convertErr(err)
	}
	if _, err := s.tool(ctx, "vips", "copy", ppm, filepath.Join(dir, widest+".webp")+webpOpts); err != nil {
		return convertErr(err)
	}
	for _, w := range s.cfg.Widths[1:] {
		out := filepath.Join(dir, strconv.Itoa(w)+".webp") + webpOpts
		if _, err := s.tool(ctx, "vips", "thumbnail", ppm, out, strconv.Itoa(w), "--height", "1000000"); err != nil {
			return convertErr(err)
		}
	}
	return nil
}
