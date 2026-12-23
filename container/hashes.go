package main

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"regexp"
	"strconv"
	"strings"
)

const (
	maxHashes  = 2000
	maxDraws   = 50_000
	maxPagePx  = 300_000_000
	smallSide  = 64
	maxSmallPx = 32_768
	pageHashPx = pdqMaxDim
)

// checkJSON is check.json. The reader takes a file with anything in Skipped as not checked.
type checkJSON struct {
	V        int           `json:"v"`
	Pages    []pictureHash `json:"pages"`
	Pictures pictureHashes `json:"pictures"`
}

type pictureHashes struct {
	Found   int           `json:"found"`
	Hashed  int           `json:"hashed"`
	Skipped int           `json:"skipped"`
	Hashes  []pictureHash `json:"hashes"`
}

// hashPages draws every page small and hashes it. One that fails fails them all: there is no partial list of pages.
func (s *Server) hashPages(ctx context.Context, pdf string, pages int) ([]pictureHash, error) {
	out := make([]pictureHash, 0, pages)
	base := s.dir("scratch", "page")
	defer os.Remove(base + ".ppm")
	for n := 1; n <= pages; n++ {
		page := strconv.Itoa(n)
		if _, err := s.tool(ctx, "pdftoppm", "-f", page, "-l", page, "-scale-to", strconv.Itoa(pageHashPx), "-singlefile", pdf, base); err != nil {
			return nil, fmt.Errorf("page %d: %w", n, err)
		}
		h, err := hashNetpbm(base+".ppm", s.cfg.MaxImagePx)
		if err != nil {
			return nil, fmt.Errorf("page %d: %w", n, err)
		}
		os.Remove(base + ".ppm") // a tool that writes nothing must not leave the page before in its place
		out = append(out, h.upright())
	}
	return out, nil
}

// drawing is one line of pdfimages -list: one use of a picture on a page. num counts on over the pages; the files pdfimages
// writes for one page alone are numbered the same way from 0.
type drawing struct {
	page, num, w, h int
	kind            string // image, stencil, mask or smask
	enc             string // how it is stored: "image" for plain pixels, else its own format, jpeg for one
	id              string // the picture's object, "12 0"; empty for one written inside the page itself
}

// key names the picture: a mask is listed under the object it belongs to, and each inline one is its own.
func (d drawing) key() string {
	if d.id == "" {
		return fmt.Sprintf("%s in page %d, %d", d.kind, d.page, d.num)
	}
	return d.kind + " " + d.id
}

func isSmall(w, h int) bool { return min(w, h) < smallSide }

var reObjectNumber = regexp.MustCompile(`^\d+$`)

// parseDrawing reads one line of pdfimages -list. ok is false for the two header lines, err is set for one it cannot read.
func parseDrawing(line string) (d drawing, ok bool, err error) {
	f := strings.Fields(line)
	if len(f) == 0 || f[0] == "page" || strings.HasPrefix(f[0], "-----") {
		return d, false, nil
	}
	if len(f) < 11 {
		return d, false, fmt.Errorf("pdfimages: %q", line)
	}
	for i, p := range map[int]*int{0: &d.page, 1: &d.num, 3: &d.w, 4: &d.h} {
		if *p, err = strconv.Atoi(f[i]); err != nil || *p < 0 {
			return d, false, fmt.Errorf("pdfimages: %q", line)
		}
	}
	d.kind, d.enc = f[2], f[8]
	if !strings.HasPrefix(f[10], "[") {
		if len(f) < 12 || !reObjectNumber.MatchString(f[10]) || !reObjectNumber.MatchString(f[11]) {
			return d, false, fmt.Errorf("pdfimages: %q", line)
		}
		d.id = f[10] + " " + f[11]
	}
	return d, true, nil
}

// hashPictures hashes every picture in the PDF once, however often it is drawn. The error is only for a PDF whose pictures
// cannot be listed at all, and for a ctx that ends first: another run may have the time.
func (s *Server) hashPictures(ctx context.Context, pdf string, pages int) (pictureHashes, error) {
	byPage := make(map[int][]drawing)
	drawings, unread := 0, 0
	_, err := s.run(ctx, cmdSpec{name: "pdfimages", args: []string{"-list", pdf}, env: s.env(), onLine: func(line string) {
		d, ok, err := parseDrawing(line)
		switch {
		case err != nil || ok && (drawings == maxDraws || d.page < 1 || d.page > pages):
			unread++
		case ok:
			drawings++
			byPage[d.page] = append(byPage[d.page], d)
		}
	}})
	if err != nil {
		return pictureHashes{}, err
	}

	var order []string                     // pictures in the order they are first drawn
	hashes := make(map[string]pictureHash) // an empty one has no hash yet
	counted := make(map[string]bool)
	find := func(key string) {
		if _, known := hashes[key]; !known {
			hashes[key] = pictureHash{}
			order = append(order, key)
		}
	}
	listed := make(map[string]bool)
	hashed := 0
	for n := 1; n <= pages; n++ {
		small := make(map[string]int) // pixels of each small picture, or of its mask where that has more
		smallPx, px := 0, int64(0)
		var todo []drawing
		for _, d := range byPage[n] {
			if d.id != "" {
				listed[d.id] = true
			}
			px += int64(d.w) * int64(d.h)
			key := d.key()
			if !isSmall(d.w, d.h) {
				find(key)
				if hashes[key].Hash == "" {
					todo = append(todo, d)
				}
			} else {
				id := cmp.Or(d.id, key)
				small[id] = max(small[id], d.w*d.h)
			}
		}
		for _, area := range small {
			smallPx += area
		}
		if smallPx >= maxSmallPx {
			for key := range small {
				counted[key] = true
			}
		}
		if len(todo) == 0 || hashed >= maxHashes {
			continue
		}
		if px > maxPagePx {
			log.Printf("hash: page %d draws %d pixels of pictures, none is unpacked", n, px)
			continue
		}
		if err := s.unpackPictures(ctx, pdf, n, func(num int, path string) {
			for _, d := range todo {
				if d.num-byPage[n][0].num != num || hashed >= maxHashes || hashes[d.key()].Hash != "" {
					continue
				}
				h, err := hashNetpbm(path, s.cfg.MaxImagePx)
				if err != nil {
					log.Printf("hash: picture %d of page %d: %v", num, n, err)
					continue
				}
				if h.Quality == 0 && d.enc != "image" { // pdfimages writes an empty picture for one it cannot decode
					log.Printf("hash: picture %d of page %d: nothing in its %s", num, n, d.enc)
					continue
				}
				hashes[d.key()] = h
				hashed++
			}
		}); err != nil {
			log.Printf("hash: pictures of page %d: %v", n, err)
		}
		if ctx.Err() != nil {
			return pictureHashes{}, ctx.Err()
		}
	}

	unlisted, err := unlistedPictures(pdf, listed)
	if err != nil {
		return pictureHashes{}, err
	}
	out := pictureHashes{Hashes: make([]pictureHash, 0, hashed)}
	for _, key := range order {
		if h := hashes[key]; h.Hash != "" {
			out.Hashes = append(out.Hashes, h)
		}
	}
	out.Hashed = len(out.Hashes)
	out.Skipped = len(order) - out.Hashed + len(counted) + unlisted + unread
	out.Found = out.Hashed + out.Skipped
	return out, nil
}

// unpackPictures has pdfimages write one page's pictures and gives each file to use with its number, then removes them.
func (s *Server) unpackPictures(ctx context.Context, pdf string, page int, use func(num int, path string)) error {
	dir, err := os.MkdirTemp(s.dir("scratch"), "pictures-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	n := strconv.Itoa(page)
	_, runErr := s.tool(ctx, "pdfimages", "-f", n, "-l", n, pdf, dir+"/p")
	if runErr != nil {
		return runErr // the last file may be half written
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, f := range files {
		num, _, _ := strings.Cut(strings.TrimPrefix(f.Name(), "p-"), ".")
		if i, err := strconv.Atoi(num); err == nil && ctx.Err() == nil {
			use(i, dir+"/"+f.Name())
		}
	}
	return nil
}

var (
	reObject   = regexp.MustCompile(`^(\d+) (\d+) obj\b`)
	reImageXO  = regexp.MustCompile(`/Subtype\s*/Image\b`)
	reMaskRef  = regexp.MustCompile(`/S?Mask\s+(\d+) (\d+) R\b`)
	rePxWidth  = regexp.MustCompile(`/Width\s+(\d+)\b`)
	rePxHeight = regexp.MustCompile(`/Height\s+(\d+)\b`)
)

// maxDict bounds the part of an object read before its stream.
const maxDict = 64 << 10

// unlistedPictures compares the pictures stored in the PDF with the listed ones and counts the difference. The file is
// pdftocairo's own, which starts every object on a line of its own.
func unlistedPictures(pdf string, listed map[string]bool) (int, error) {
	f, err := os.Open(pdf)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	stored := make(map[string][]byte)
	r := bufio.NewReaderSize(f, 1<<20)
	id := ""
	var dict []byte
	lineStart := true
	for {
		line, err := r.ReadSlice('\n')
		if m := reObject.FindSubmatch(line); m != nil && lineStart {
			id, dict = string(m[1])+" "+string(m[2]), nil
		}
		if id != "" {
			dict = append(dict, line...)
			end := bytes.Contains(line, []byte("stream")) || bytes.Contains(line, []byte("endobj"))
			if end || len(dict) > maxDict {
				if reImageXO.Match(dict) {
					if _, twice := stored[id]; twice {
						return 0, fmt.Errorf("object %s is in the file twice", id)
					}
					stored[id] = dict
				} else if !end {
					return 0, fmt.Errorf("object %s is too long to read", id)
				}
				id = ""
			}
		}
		lineStart = err == nil
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil && !errors.Is(err, bufio.ErrBufferFull) {
			return 0, err
		}
	}
	covered := make(map[string]bool)
	for id := range listed {
		dict, ok := stored[id]
		if !ok {
			return 0, fmt.Errorf("picture %s is drawn but not found in the file", id)
		}
		covered[id] = true
		for _, m := range reMaskRef.FindAllSubmatch(dict, -1) {
			covered[string(m[1])+" "+string(m[2])] = true
		}
	}
	n, smallPx := 0, 0
	for id, dict := range stored {
		if covered[id] {
			continue
		}
		if w, h := pdfNumber(rePxWidth, dict), pdfNumber(rePxHeight, dict); w > 0 && h > 0 && isSmall(w, h) {
			smallPx += w * h
		} else {
			n++
		}
	}
	if smallPx >= maxSmallPx {
		n++
	}
	return n, nil
}

func pdfNumber(re *regexp.Regexp, dict []byte) int {
	m := re.FindSubmatch(dict)
	if m == nil {
		return 0
	}
	n, _ := strconv.Atoi(string(m[1]))
	return n
}
