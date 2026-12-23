package main

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"math/bits"
	"os"
	"path/filepath"
	"testing"
)

// The distances PDQ's authors give (pdq/README.md): two hashes up to pdqMatch bits apart are taken as one picture, and an
// implementation is right when it stays within pdqSame of theirs.
const (
	pdqMatch = 31
	pdqSame  = 10
)

// made is a made-up picture: blobs of color over a slope, with a fine grain.
func made(seed, w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	n := uint32(seed)*2654435761 + 1
	below := func(limit uint32) int {
		n ^= n << 13
		n ^= n >> 17
		n ^= n << 5
		return int((n >> 8) % limit)
	}
	var blobs [12][6]int
	for i := range blobs {
		blobs[i] = [6]int{below(1000), below(1000), 50 + below(200), below(256), below(256), below(256)}
	}
	for y := range h {
		for x := range w {
			u, v := (2*x+1)*500/w, (2*y+1)*500/h
			c := [3]int{80 + 90*u/1000, 80 + 90*v/1000, 120}
			for _, b := range blobs {
				if (u-b[0])*(u-b[0])+(v-b[1])*(v-b[1]) < b[2]*b[2] {
					c = [3]int{b[3], b[4], b[5]}
				}
			}
			grain := (x*7+y*13)%9 - 4
			i := img.PixOffset(x, y)
			for k := range 3 {
				img.Pix[i+k] = uint8(max(0, min(255, c[k]+grain)))
			}
			img.Pix[i+3] = 255
		}
	}
	return img
}

// enlarged is the picture with every pixel repeated n times each way.
func enlarged(img *image.RGBA, n int) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, n*img.Rect.Dx(), n*img.Rect.Dy()))
	for y := range out.Rect.Dy() {
		for x := range out.Rect.Dx() {
			out.SetRGBA(x, y, img.RGBAAt(x/n, y/n))
		}
	}
	return out
}

func ppmOf(img *image.RGBA) []byte {
	b := img.Bounds()
	out := fmt.Appendf(nil, "P6\n%d %d\n255\n", b.Dx(), b.Dy())
	for i := 0; i < len(img.Pix); i += 4 {
		out = append(out, img.Pix[i:i+3]...)
	}
	return out
}

func hashPPM(t testing.TB, img *image.RGBA) pictureHash {
	t.Helper()
	path := filepath.Join(t.TempDir(), "p.ppm")
	if err := os.WriteFile(path, ppmOf(img), 0o600); err != nil {
		t.Fatal(err)
	}
	h, err := hashNetpbm(path, 100_000_000)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func distance(t testing.TB, a, b string) int {
	t.Helper()
	x, err1 := hex.DecodeString(a)
	y, err2 := hex.DecodeString(b)
	if err1 != nil || err2 != nil || len(x) != 32 || len(y) != 32 {
		t.Fatalf("not two PDQ hashes: %q, %q", a, b)
	}
	n := 0
	for i := range x {
		n += bits.OnesCount8(x[i] ^ y[i])
	}
	return n
}

// The expected values came from the loops of PDQ's C++ reference, given the same made-up pictures.
func TestPDQEqualsTheReferenceLoops(t *testing.T) {
	for _, c := range []struct {
		seed, w, h int
		want       string
		quality    int
	}{
		{1, 64, 64, "9652368ce9b56659d24b49d266da52d8c8732c2d498b49db0e59c9b479e6362f", 100},
		{2, 512, 512, "59202f007d82e878fe4cf043693dfe1ff017c07dd07e80bf25bca4b7803707e9", 42},
		{3, 1024, 576, "31bfb980738657efe463f84738c2799d8439847b4a40f3a073bc6358ff148cc1", 100},
		{4, 131, 977, "26698d1bd264d3ca2e5b95244ed856d6a5b766a4d94a4f5992a529db59521cb9", 100},
		{5, 5, 5, "91a496a56e5b69d8c3f064d991a49b663e0f9e2791a4b6a56e5b61d8c1f064d9", 55},
		{6, 700, 63, "b79599554d2d25296add5b3a60eaa2509a9697aa65416c949f3bd369c36968c6", 58},
	} {
		if got := hashPPM(t, made(c.seed, c.w, c.h)); got.Hash != c.want || got.Quality != c.quality {
			t.Errorf("picture %d (%dx%d) = %+v, want %s, %d", c.seed, c.w, c.h, got, c.want, c.quality)
		}
	}
}

func TestPDQOfTurnedAndMirroredPictures(t *testing.T) {
	img := made(10, 640, 480)
	own := hashPPM(t, img)
	if len(own.Turned) != 7 {
		t.Fatalf("%d other positions, want 7", len(own.Turned))
	}
	for name, c := range map[string]struct{ swap, flipX, flipY bool }{
		"mirrored": {false, true, false}, "upside down": {false, false, true}, "half a turn": {false, true, true},
		"over the diagonal": {true, false, false}, "a quarter turn": {true, true, false}, "three quarters": {true, false, true},
		"over the other diagonal": {true, true, true},
	} {
		w, h := 640, 480
		if c.swap {
			w, h = h, w
		}
		other := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				sx, sy := x, y
				if c.flipX {
					sx = w - 1 - x
				}
				if c.flipY {
					sy = h - 1 - y
				}
				if c.swap {
					sx, sy = sy, sx
				}
				other.SetRGBA(x, y, img.RGBAAt(sx, sy))
			}
		}
		got, near := hashPPM(t, other).Hash, 0
		for _, h := range own.Turned {
			if distance(t, got, h) <= pdqMatch {
				near++
			}
		}
		if near != 1 {
			t.Errorf("%s: near %d of the turned hashes, want one", name, near)
		}
		if d := distance(t, got, own.Hash); d < 80 {
			t.Errorf("%s: only %d bits from the picture itself", name, d)
		}
	}
}

func TestEqualTurnedHashesAreLeftOut(t *testing.T) {
	var flat, diagonal [pdqBits * pdqBits]float32
	for i := range pdqBits {
		for j := range pdqBits {
			diagonal[i*pdqBits+j] = float32((i*j*37+(i+j)*11)%101) - 50
		}
	}
	if n := len(pdqTurns(flat)); n != 1 {
		t.Errorf("nothing in it: %d hashes, want 1", n)
	}
	if n := len(pdqTurns(diagonal)); n != 4 {
		t.Errorf("the same over its diagonal: %d hashes, want 4", n)
	}
}

func TestPDQStaysNearAfterSmallChanges(t *testing.T) {
	img := made(11, 800, 600)
	own := hashPPM(t, img).Hash
	change := func(f func(x, y int, c uint8) int) *image.RGBA {
		out := image.NewRGBA(img.Rect)
		for i := range out.Pix {
			out.Pix[i] = uint8(max(0, min(255, f(i/4%800, i/4/800, img.Pix[i]))))
		}
		return out
	}
	for name, other := range map[string]*image.RGBA{
		"brighter":      change(func(_, _ int, c uint8) int { return int(c) + 12 }),
		"less contrast": change(func(_, _ int, c uint8) int { return 25 + int(c)*8/10 }),
		"a small mark": change(func(x, y int, c uint8) int {
			if x > 700 && y > 560 {
				return 255
			}
			return int(c)
		}),
	} {
		if d := distance(t, hashPPM(t, other).Hash, own); d > pdqMatch {
			t.Errorf("%s: %d bits apart", name, d)
		}
	}
	for seed := 100; seed < 120; seed++ {
		if d := distance(t, hashPPM(t, made(seed, 300, 200)).Hash, own); d < 80 {
			t.Errorf("another picture (%d) is only %d bits away", seed, d)
		}
	}
}

// A provider hashes the picture it was given, at its own size and as its own JPEG.
func TestPDQHoldsForAnotherSizeOrFormat(t *testing.T) {
	want := hashPPM(t, made(7, 900, 600))
	if want.Quality < 50 {
		t.Fatalf("quality %d: this picture proves nothing", want.Quality)
	}
	if d := distance(t, hashPPM(t, enlarged(made(7, 900, 600), 3)).Hash, want.Hash); d > 4 {
		t.Errorf("three times the size: %d bits apart", d)
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, made(7, 900, 600), &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "p.jpg")
	os.WriteFile(path, buf.Bytes(), 0o600)
	h, err := hashJPEG(path, 100_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if d := distance(t, h.Hash, want.Hash); d > 6 {
		t.Errorf("as a JPEG: %d bits apart", d)
	}
}

func TestPDQOfAFlatPictureHasNoQuality(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 300, 200))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	if h := hashPPM(t, img); h.Quality != 0 || len(h.Hash) != 64 {
		t.Errorf("flat picture = %+v", h)
	}
}

func TestBrokenPicturesAreRefusedAndNeverHashed(t *testing.T) {
	good := ppmOf(made(1, 40, 30))
	for name, b := range map[string][]byte{
		"empty":            {},
		"another format":   []byte("P3\n1 1\n255\n0 0 0\n"),
		"cut short":        good[:len(good)-1],
		"header only":      []byte("P6\n40 30\n255\n"),
		"no size":          []byte("P6\n"),
		"negative":         []byte("P6\n-40 30\n255\n"),
		"zero wide":        []byte("P6\n0 30\n255\n"),
		"small":            ppmOf(made(1, 40, 4)),
		"large":            []byte("P6\n99999 99999\n255\n"),
		"overflowing side": []byte("P6\n99999999999999999999 9\n255\n"),
		"16 bit":           []byte("P6\n40 30\n65535\n"),
	} {
		path := filepath.Join(t.TempDir(), "p")
		os.WriteFile(path, b, 0o600)
		if h, err := hashNetpbm(path, 100_000_000); err == nil || h.Hash != "" {
			t.Errorf("%s = %+v, %v", name, h, err)
		}
	}
	var buf bytes.Buffer
	jpeg.Encode(&buf, made(1, 400, 300), nil)
	cut := filepath.Join(t.TempDir(), "p.jpg")
	os.WriteFile(cut, buf.Bytes()[:buf.Len()/2], 0o600)
	if h, err := hashJPEG(cut, 100_000_000); err == nil {
		t.Errorf("half a JPEG = %+v", h)
	}
	os.WriteFile(cut, buf.Bytes(), 0o600)
	if h, err := hashJPEG(cut, 400*300-1); err == nil {
		t.Errorf("JPEG = %+v", h)
	}
}

func TestNetpbmGrayAndBlackAndWhite(t *testing.T) {
	img := made(9, 200, 160)
	gray, mono := []byte("P5\n200 160\n255\n"), []byte("P4\n200 160\n")
	bw := image.NewRGBA(img.Bounds())
	for y := range 160 {
		row := make([]byte, 25)
		for x := range 200 {
			c := img.RGBAAt(x, y)
			v := uint8(math.Round(float64(lumaOf(c.R, c.G, c.B))))
			gray = append(gray, v)
			if v < 128 {
				row[x/8] |= 128 >> (x % 8)
				bw.SetRGBA(x, y, color.RGBA{0, 0, 0, 255})
			} else {
				bw.SetRGBA(x, y, color.RGBA{255, 255, 255, 255})
			}
		}
		mono = append(mono, row...)
	}
	for name, c := range map[string]struct {
		b    []byte
		want pictureHash
	}{"gray": {gray, hashPPM(t, img)}, "black and white": {mono, hashPPM(t, bw)}} {
		path := filepath.Join(t.TempDir(), "p")
		os.WriteFile(path, c.b, 0o600)
		h, err := hashNetpbm(path, 100_000_000)
		if err != nil || distance(t, h.Hash, c.want.Hash) > 2 {
			t.Errorf("%s = %+v, %v, want %+v", name, h, err, c.want)
		}
	}
}
