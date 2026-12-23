package main

import (
	"bytes"
	"compress/zlib"
	"context"
	"fmt"
	"image"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// pdfDoc writes a PDF by hand, so a test decides what lies in it.
type pdfDoc struct {
	objs  []string
	pages []string // each page's content stream
	names []string // resource entries shared by all pages: "/XObject|/Im1 3 0 R"
}

func (d *pdfDoc) add(body string) int {
	d.objs = append(d.objs, body)
	return len(d.objs) + 2 // 1 is the catalog, 2 the page tree
}

func (d *pdfDoc) stream(dict, data string) int {
	return d.add(fmt.Sprintf("<< %s /Length %d >>\nstream\n%s\nendstream", dict, len(data), data))
}

func deflate(b []byte) string {
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.String()
}

func rgbOf(img *image.RGBA) []byte {
	return ppmOf(img)[len(fmt.Sprintf("P6\n%d %d\n255\n", img.Rect.Dx(), img.Rect.Dy())):]
}

// picture adds an image under a name; extra goes into its dictionary.
func (d *pdfDoc) picture(name string, img *image.RGBA, extra string) {
	n := d.stream(fmt.Sprintf("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode %s",
		img.Rect.Dx(), img.Rect.Dy(), extra), deflate(rgbOf(img)))
	d.names = append(d.names, fmt.Sprintf("/XObject|/%s %d 0 R", name, n))
}

// drawAt draws a named picture at x, y, w wide and h high on a page of 960 by 540.
func drawAt(name string, x, y, w, h int) string {
	return fmt.Sprintf("q %d 0 0 %d %d %d cm /%s Do Q\n", w, h, x, y, name)
}

func (d *pdfDoc) write(t testing.TB) string {
	t.Helper()
	res := map[string]string{}
	for _, n := range d.names {
		kind, entry, _ := strings.Cut(n, "|")
		res[kind] += entry + " "
	}
	var dict strings.Builder
	for kind, entries := range res {
		fmt.Fprintf(&dict, "%s << %s>> ", kind, entries)
	}
	var kids strings.Builder
	for _, content := range d.pages {
		c := d.stream("", content)
		p := d.add(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << %s>> /Contents %d 0 R >>", dict.String(), c))
		fmt.Fprintf(&kids, "%d 0 R ", p)
	}
	all := append([]string{"<< /Type /Catalog /Pages 2 0 R >>", fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", kids.String(), len(d.pages))}, d.objs...)
	var b bytes.Buffer
	b.WriteString("%PDF-1.5\n")
	at := make([]int, len(all))
	for i, o := range all {
		at[i] = b.Len()
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", i+1, o)
	}
	x := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(all)+1)
	for _, o := range at {
		fmt.Fprintf(&b, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(all)+1, x)
	path := filepath.Join(t.TempDir(), "made.pdf")
	if err := os.WriteFile(path, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// realServer runs poppler itself. The corpus runs in the image; this is for where poppler is installed.
func realServer(t *testing.T) *Server {
	t.Helper()
	for _, tool := range []string{"pdftocairo", "pdftoppm", "pdfimages", "pdfinfo", "pdftotext"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("NOT PROVEN HERE: %v", err)
		}
	}
	s := testServer(t, nil)
	s.run = func(ctx context.Context, spec cmdSpec) ([]byte, error) {
		spec.env = append(slices.Clone(spec.env), "PATH="+os.Getenv("PATH"))
		return runCmd(ctx, spec)
	}
	for _, d := range []string{"scratch", "home", "in"} {
		if err := os.MkdirAll(s.dir(d), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

// finished is the PDF as a conversion leaves it: rewritten by pdftocairo.
func finished(t *testing.T, s *Server, path string) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), "finished.pdf")
	if _, err := s.tool(context.Background(), "pdftocairo", "-pdf", path, out); err != nil {
		t.Fatal(err)
	}
	return out
}

func checkOf(t *testing.T, s *Server, pdf string, pages int) *checkJSON {
	t.Helper()
	c, err := s.hashPDF(context.Background(), pdf, pages)
	if err != nil {
		t.Fatal(err)
	}
	p := c.Pictures
	if len(c.Pages) != pages || p.Hashed != len(p.Hashes) || p.Found != p.Hashed+p.Skipped {
		t.Fatalf("counts do not add up: %d pages, %+v", len(c.Pages), p)
	}
	return c
}

// holds says whether one of the hashes is that of the picture.
func holds(t *testing.T, hashes []pictureHash, img *image.RGBA) bool {
	t.Helper()
	want := hashPPM(t, img).Hash
	return slices.ContainsFunc(hashes, func(h pictureHash) bool { return distance(t, h.Hash, want) <= 4 })
}

func TestEveryPictureInADeckIsHashedWhole(t *testing.T) {
	s := realServer(t)
	third, cropped, last, masked := made(21, 640, 400), made(22, 500, 700), made(23, 300, 300), made(24, 400, 260)
	var d pdfDoc
	d.picture("Third", third, "")
	d.picture("Cropped", cropped, "")
	d.picture("Last", last, "")
	alpha := make([]byte, 400*260)
	for i := range alpha {
		alpha[i] = byte(i % 400 * 255 / 400)
	}
	mask := d.stream("/Type /XObject /Subtype /Image /Width 400 /Height 260 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", deflate(alpha))
	d.picture("Masked", masked, fmt.Sprintf("/SMask %d 0 R", mask))
	d.pages = []string{
		drawAt("Third", 40, 60, 320, 200) + "q 500 100 200 200 re W n\n" + drawAt("Cropped", 450, 50, 300, 420) + "Q\n",
		drawAt("Third", 0, 0, 960, 540) + drawAt("Masked", 100, 100, 400, 260),
		drawAt("Last", 10, 10, 300, 300) + drawAt("Last", 500, 10, 300, 300),
	}
	pdf := finished(t, s, d.write(t))
	c := checkOf(t, s, pdf, 3)
	if c.Pictures.Skipped != 0 {
		t.Errorf("skipped = %d, want 0", c.Pictures.Skipped)
	}
	if c.Pictures.Hashed != 5 { // four pictures and one mask
		t.Errorf("hashed = %d, want 5: %+v", c.Pictures.Hashed, c.Pictures)
	}
	for name, img := range map[string]*image.RGBA{"third": third, "cropped": cropped, "last": last, "masked": masked} {
		if !holds(t, c.Pictures.Hashes, img) {
			t.Errorf("no hash of the %s picture", name)
		}
	}
	// The page a visitor sees is drawn 3840 wide.
	wide := s.dir("scratch", "wide")
	if _, err := s.tool(context.Background(), "pdftoppm", "-f", "1", "-l", "1", "-scale-to-x", "3840", "-scale-to-y", "-1", "-singlefile", pdf, wide); err != nil {
		t.Fatal(err)
	}
	h, err := hashNetpbm(wide+".ppm", s.cfg.MaxImagePx)
	if err != nil || distance(t, h.Hash, c.Pages[0].Hash) > pdqSame {
		t.Errorf("page 1 as shown = %+v, %v; as hashed = %+v", h, err, c.Pages[0])
	}
}

func TestPicturesInPatterns(t *testing.T) {
	s := realServer(t)
	var d pdfDoc
	d.picture("Tile", made(31, 200, 200), "")
	im := strings.TrimPrefix(d.names[0], "/XObject|")
	tile := d.stream(fmt.Sprintf("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 200 200] /XStep 200 /YStep 200 /Resources << /XObject << %s >> >>", im),
		"200 0 0 200 0 0 cm /Tile Do")
	d.names = append(d.names, fmt.Sprintf("/Pattern|/P1 %d 0 R", tile))
	d.pages = []string{"/Pattern cs /P1 scn 0 0 960 540 re f\n"}
	for name, pdf := range map[string]string{"as written": d.write(t), "finished": finished(t, s, d.write(t))} {
		c := checkOf(t, s, pdf, 1)
		if c.Pictures.Skipped == 0 && c.Pictures.Hashed == 0 {
			t.Errorf("%s: nothing found", name)
		}
		t.Logf("%s: %+v", name, c.Pictures)
	}
}

func TestSmallPictures(t *testing.T) {
	s := realServer(t)
	var first, second pdfDoc
	content := ""
	for i := range 3 {
		name := fmt.Sprintf("S%d", i)
		first.picture(name, made(41+i, 63, 4000), "")
		content += drawAt(name, 63*i, 0, 63, 540)
	}
	first.pages = []string{content}
	if c := checkOf(t, s, finished(t, s, first.write(t)), 1); c.Pictures.Skipped != 3 {
		t.Errorf("first page: %+v", c.Pictures)
	}

	content = ""
	for i := range 8 {
		name := fmt.Sprintf("I%d", i)
		second.picture(name, made(50+i, 48, 48), "")
		content += drawAt(name, 100*i, 100, 24, 24)
	}
	second.pages = []string{content}
	if c := checkOf(t, s, finished(t, s, second.write(t)), 1); c.Pictures.Found != 0 {
		t.Errorf("second page: %+v", c.Pictures)
	}
}

func TestPagesWithoutPictures(t *testing.T) {
	s := realServer(t)
	var d pdfDoc
	d.pages = []string{"0.2 0.4 0.8 rg 100 100 300 200 re f\n", ""}
	c := checkOf(t, s, finished(t, s, d.write(t)), 2)
	if c.Pictures.Found != 0 || c.Pages[1].Quality != 0 {
		t.Errorf("check = %+v", c)
	}
	if b := string(mustJSON(t, c)); !strings.Contains(b, `"hashes":[]`) {
		t.Errorf("an empty list is not null: %s", b)
	}
}

// listing plays pdfimages: the lines it lists and the files it writes for a page.
type listing struct {
	lines []string
	files map[string]map[string][]byte // page, file name, content
	fail  map[string]bool
	hold  bool // unpacking waits for the end of ctx
}

const listHeader = "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n--------------------------------------------------------------------------------------------\n"

func (l listing) run(ctx context.Context, spec cmdSpec) ([]byte, error) {
	if spec.name != "pdfimages" {
		return nil, fmt.Errorf("fake: unexpected tool %s", spec.name)
	}
	if spec.args[0] == "-list" {
		for _, line := range strings.Split(strings.TrimSuffix(listHeader, "\n"), "\n") {
			spec.onLine(line)
		}
		for _, line := range l.lines {
			spec.onLine(line)
		}
		return nil, nil
	}
	if l.hold {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	page, root := after(spec.args, "-f"), spec.args[len(spec.args)-1]
	for name, b := range l.files[page] {
		os.WriteFile(filepath.Join(filepath.Dir(root), name), b, 0o600)
	}
	if l.fail[page] {
		return nil, fmt.Errorf("pdfimages: exit status 1")
	}
	return nil, nil
}

func listLine(page, num, w, h, obj int) string {
	return fmt.Sprintf("%4d %5d image %7d %5d  rgb     3   8  image  no %8d  0    72    72 1.0M 50%%", page, num, w, h, obj)
}

func storedPictures(t *testing.T, sizes ...[2]int) string {
	t.Helper()
	b := "%PDF-1.7\n"
	for i, s := range sizes {
		b += fmt.Sprintf("%d 0 obj\n<< /Length 3\n   /Type /XObject\n   /Subtype /Image\n   /Width %d\n   /Height %d\n>>\nstream\nabc\nendstream\nendobj\n", i+1, s[0], s[1])
	}
	path := filepath.Join(t.TempDir(), "stored.pdf")
	os.WriteFile(path, []byte(b), 0o600)
	return path
}

func TestFoundIsHashedAndSkipped(t *testing.T) {
	good, flat := ppmOf(made(61, 100, 80)), ppmOf(image.NewRGBA(image.Rect(0, 0, 100, 80)))
	asJPEG := strings.Replace(listLine(1, 0, 100, 80, 1), "8  image", "8  jpeg ", 1)
	mask := strings.Replace(listLine(1, 1, 63, 4000, 1), "image", "smask", 1)
	two := storedPictures(t, [2]int{100, 80}, [2]int{100, 80})
	both := []string{listLine(1, 0, 100, 80, 1), listLine(1, 1, 100, 80, 2)}
	for name, c := range map[string]struct {
		pdf             string
		l               listing
		hashed, skipped int
	}{
		"both there":                 {two, listing{lines: both, files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good}}}, 2, 0},
		"one file missing":           {two, listing{lines: both, files: map[string]map[string][]byte{"1": {"p-000.ppm": good}}}, 1, 1},
		"one cut short":              {two, listing{lines: both, files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good[:900]}}}, 1, 1},
		"the tool fails":             {two, listing{lines: both, files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good}}, fail: map[string]bool{"1": true}}, 0, 2},
		"a line that cannot be read": {two, listing{lines: append(slices.Clone(both), "1 2 image x y"), files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good}}}, 2, 1},
		"a page past the last":       {two, listing{lines: append(slices.Clone(both), listLine(2, 2, 100, 80, 1)), files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good}}}, 2, 1},
		"stored, not listed":         {storedPictures(t, [2]int{100, 80}, [2]int{100, 80}, [2]int{900, 900}), listing{lines: both, files: map[string]map[string][]byte{"1": {"p-000.ppm": good, "p-001.ppm": good}}}, 2, 1},
		"large":                      {storedPictures(t, [2]int{60000, 60000}), listing{lines: []string{listLine(1, 0, 60000, 60000, 1)}, files: map[string]map[string][]byte{"1": {"p-000.ppm": good}}}, 0, 1},
		"a flat picture":             {storedPictures(t, [2]int{100, 80}), listing{lines: both[:1], files: map[string]map[string][]byte{"1": {"p-000.ppm": flat}}}, 1, 0},
		"a jpeg is read":             {storedPictures(t, [2]int{100, 80}), listing{lines: []string{asJPEG}, files: map[string]map[string][]byte{"1": {"p-000.ppm": good}}}, 1, 0},
		"a jpeg that stays empty":    {storedPictures(t, [2]int{100, 80}), listing{lines: []string{asJPEG}, files: map[string]map[string][]byte{"1": {"p-000.ppm": flat}}}, 0, 1},
		"a mask has a size too":      {storedPictures(t, [2]int{1, 1}), listing{lines: []string{listLine(1, 0, 1, 1, 1), mask}}, 0, 1},
		"another size than listed":   {storedPictures(t, [2]int{100, 80}), listing{lines: both[:1], files: map[string]map[string][]byte{"1": {"p-000.ppm": ppmOf(made(1, 100, 4))}}}, 0, 1},
	} {
		s := testServer(t, nil)
		os.MkdirAll(s.dir("scratch"), 0o700)
		s.run = c.l.run
		p, err := s.hashPictures(context.Background(), c.pdf, 1)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if p.Hashed != c.hashed || p.Skipped != c.skipped || p.Found != c.hashed+c.skipped || len(p.Hashes) != c.hashed {
			t.Errorf("%s: %+v, want %d hashed and %d skipped", name, p, c.hashed, c.skipped)
		}
	}
}

func TestUnlistedPictures(t *testing.T) {
	for name, c := range map[string]struct {
		sizes [][2]int
		want  int
	}{
		"unlisted pictures are added up": {slices.Repeat([][2]int{{63, 540}}, 10), 1},
		"a few small ones":               {slices.Repeat([][2]int{{48, 48}}, 8), 0},
	} {
		if n, err := unlistedPictures(storedPictures(t, c.sizes...), nil); err != nil || n != c.want {
			t.Errorf("%s: %d, %v, want %d", name, n, err, c.want)
		}
	}

	for name, change := range map[string][2]string{
		"an object number is there once": {"2 0 obj", "1 0 obj"},
		"an object is read to its end":   {"2 0 obj\n<<", "2 0 obj\n<<" + strings.Repeat(" ", maxDict) + "\n"},
	} {
		path := storedPictures(t, [2]int{300, 300}, [2]int{8, 8})
		b, _ := os.ReadFile(path)
		os.WriteFile(path, bytes.Replace(b, []byte(change[0]), []byte(change[1]), 1), 0o600)
		if n, err := unlistedPictures(path, nil); err == nil {
			t.Errorf("%s: not refused, %d", name, n)
		}
	}
}

func TestCapAndTime(t *testing.T) {
	const n = maxHashes + 3
	sizes, lines, files := make([][2]int, n), make([]string, n), map[string]map[string][]byte{}
	small := ppmOf(made(62, 64, 64))
	for i := range n {
		sizes[i] = [2]int{64, 64}
		page := i/500 + 1
		lines[i] = listLine(page, i, 64, 64, i+1)
		if files[itoa(page)] == nil {
			files[itoa(page)] = map[string][]byte{}
		}
		files[itoa(page)][fmt.Sprintf("p-%03d.ppm", i%500)] = small
	}
	pdf := storedPictures(t, sizes...)
	s := testServer(t, nil)
	os.MkdirAll(s.dir("scratch"), 0o700)
	s.run = listing{lines: lines, files: files}.run
	p, err := s.hashPictures(context.Background(), pdf, 5)
	if err != nil || p.Hashed != maxHashes || p.Skipped != 3 || p.Found != n {
		t.Errorf("over the cap: found %d, hashed %d, skipped %d, %v", p.Found, p.Hashed, p.Skipped, err)
	}

	s.run = listing{lines: lines[:2], hold: true}.run
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if p, err = s.hashPictures(ctx, storedPictures(t, sizes[:2]...), 5); err == nil {
		t.Errorf("out of time: %+v", p)
	}
}

func TestUnreadableObjects(t *testing.T) {
	path := filepath.Join(t.TempDir(), "odd.pdf")
	os.WriteFile(path, []byte("%PDF-1.7\n<< /Subtype /Image >>\n"), 0o600)
	s := testServer(t, nil)
	os.MkdirAll(s.dir("scratch"), 0o700)
	s.run = listing{lines: []string{listLine(1, 0, 100, 80, 1)}}.run
	if p, err := s.hashPictures(context.Background(), path, 1); err == nil {
		t.Errorf("pictures = %+v", p)
	}
}
