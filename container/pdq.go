package main

// PDQ, the perceptual picture hash, ported from the C++ reference in facebook/ThreatExchange (pdq/cpp: hashing/pdqhashing.cpp,
// hashing/torben.cpp, downscaling/downscaling.cpp, commit 4e1812990f832e0e8218dd7d171a6481a7fc75b4). torben.cpp is in the
// public domain; the rest came under this license, which covers the ported functions in this file:
//
// BSD License
//
// For ThreatExchange software
//
// Copyright (c) Meta Platforms, Inc. and affiliates.
//
// Redistribution and use in source and binary forms, with or without modification,
// are permitted provided that the following conditions are met:
//
//  * Redistributions of source code must retain the above copyright notice, this
//    list of conditions and the following disclaimer.
//
//  * Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
//  * Neither the name Facebook nor the names of its contributors may be used to
//    endorse or promote products derived from this software without specific
//    prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
// ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
// WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
// DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
// ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
// (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
// LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
// ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
// (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
// SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

import (
	"bufio"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"math"
	"os"
	"slices"
)

const (
	pdqGrid   = 64 // the picture is averaged down to this many cells a side
	pdqBits   = 16 // frequencies kept in each direction
	pdqPasses = 2
	pdqMinDim = 5 // the reference's smallest side
	// pdqMaxDim bounds memory: a longer side is first averaged over whole pixels to at most this.
	pdqMaxDim = 1024
)

// pictureHash is one PDQ hash: 64 lowercase hex digits, and 0 to 100 for how much there was to see. Turned holds the hashes
// of the same picture turned and mirrored, each different one once.
type pictureHash struct {
	Hash    string   `json:"hash"`
	Quality int      `json:"quality"`
	Turned  []string `json:"turned"`
}

// upright is the hash alone, with an empty list of others.
func (h pictureHash) upright() pictureHash {
	h.Turned = []string{}
	return h
}

var errTooSmallToHash = errors.New("picture is too small to hash")

var pdqMatrix = func() (d [pdqBits][pdqGrid]float32) {
	scale := float64(float32(math.Sqrt(2.0 / pdqGrid)))
	for i := range d {
		for j := range d[i] {
			d[i][j] = float32(scale * math.Cos(math.Pi/2/pdqGrid*float64(i+1)*float64(2*j+1)))
		}
	}
	return d
}()

// The float32(...) around each product below keeps the compiler from fusing it with the addition, so every processor
// gives the same bits.

func lumaOf(r, g, b uint8) float32 {
	return float32(float32(float32(0.299)*float32(r))+float32(float32(0.587)*float32(g))) + float32(float32(0.114)*float32(b))
}

// pdq hashes a picture given as rows of luma, 0 to 255. It uses luma as scratch space.
func pdq(luma []float32, rows, cols int) (pictureHash, error) {
	if rows < pdqMinDim || cols < pdqMinDim || len(luma) != rows*cols {
		return pictureHash{}, errTooSmallToHash
	}
	if rows != pdqGrid || cols != pdqGrid {
		alongRows, alongCols := pdqWindow(cols), pdqWindow(rows)
		aux := make([]float32, len(luma))
		for range pdqPasses {
			for i := range rows {
				pdqBox(luma[i*cols:], aux[i*cols:], cols, 1, alongRows)
			}
			for j := range cols {
				pdqBox(aux[j:], luma[j:], rows, cols, alongCols)
			}
		}
	}
	var grid [pdqGrid][pdqGrid]float32
	for i := range grid {
		y := int((float64(i) + 0.5) * float64(rows) / pdqGrid)
		for j := range grid[i] {
			x := int((float64(j) + 0.5) * float64(cols) / pdqGrid)
			grid[i][j] = luma[y*cols+x]
		}
	}
	all := pdqTurns(pdqDCT(&grid))
	return pictureHash{Hash: all[0], Quality: pdqQuality(&grid), Turned: all[1:]}, nil
}

// pdqTurns is the hash of the picture as it is, then the different ones of its seven other positions. Turning swaps rows
// and columns of the frequencies, and each mirroring changes the sign of every other one.
func pdqTurns(freq [pdqBits * pdqBits]float32) []string {
	all := make([]string, 0, 8)
	for turn := range 8 {
		swap, flipX, flipY := turn&4 != 0, turn&1 != 0, turn&2 != 0
		var f [pdqBits * pdqBits]float32
		for k := range f {
			i, j := k/pdqBits, k%pdqBits
			f[k] = freq[k]
			if swap {
				f[k] = freq[j*pdqBits+i]
			}
			if (flipX && j%2 == 0) != (flipY && i%2 == 0) {
				f[k] = -f[k]
			}
		}
		if h := pdqBitsOf(&f); !slices.Contains(all, h) {
			all = append(all, h)
		}
	}
	return all
}

func pdqBitsOf(freq *[pdqBits * pdqBits]float32) string {
	median := torben(freq[:])
	var sum [32]byte
	for k, v := range freq {
		if v > median {
			sum[31-k/8] |= 1 << (k % 8)
		}
	}
	return hex.EncodeToString(sum[:])
}

func pdqWindow(dim int) int { return (dim + 2*pdqGrid - 1) / (2 * pdqGrid) }

// pdqBox is a running mean over full elements centered on each position, over fewer at the ends.
func pdqBox(in, out []float32, n, stride, full int) {
	half := (full + 2) / 2
	var li, ri, oi, size int
	var sum float32
	for range half - 1 {
		sum += in[ri]
		size++
		ri += stride
	}
	for range full - half + 1 {
		sum += in[ri]
		size++
		out[oi] = sum / float32(size)
		ri += stride
		oi += stride
	}
	for range n - full {
		sum += in[ri]
		sum -= in[li]
		out[oi] = sum / float32(size)
		li += stride
		ri += stride
		oi += stride
	}
	for range half - 1 {
		sum -= in[li]
		size--
		out[oi] = sum / float32(size)
		li += stride
		oi += stride
	}
}

// pdqDCT is the lowest 16 by 16 frequencies of the grid without the constant ones, in rows.
func pdqDCT(a *[pdqGrid][pdqGrid]float32) (b [pdqBits * pdqBits]float32) {
	var t [pdqBits][pdqGrid]float32
	for i := range t {
		for j := range t[i] {
			var sum float32
			for k := range pdqGrid {
				sum += float32(pdqMatrix[i][k] * a[k][j])
			}
			t[i][j] = sum
		}
	}
	for i := range pdqBits {
		for j := range pdqBits {
			var sum float32
			for k := range pdqGrid {
				sum += float32(t[i][k] * pdqMatrix[j][k])
			}
			b[i*pdqBits+j] = sum
		}
	}
	return b
}

func pdqQuality(grid *[pdqGrid][pdqGrid]float32) int {
	step := func(u, v float32) int {
		d := int(float32(float32(u-v)*100) / 255)
		return max(d, -d)
	}
	sum := 0
	for i := range pdqGrid {
		for j := range pdqGrid {
			if i+1 < pdqGrid {
				sum += step(grid[i][j], grid[i+1][j])
			}
			if j+1 < pdqGrid {
				sum += step(grid[i][j], grid[i][j+1])
			}
		}
	}
	return min(sum/90, 100)
}

// torben is the median, the lower one of an even count, found without moving the values.
// Algorithm by Torben Mogensen, implementation by N. Devillard.
func torben(m []float32) float32 {
	lo, hi := m[0], m[0]
	for _, v := range m[1:] {
		lo, hi = min(lo, v), max(hi, v)
	}
	half := (len(m) + 1) / 2
	for {
		guess := (lo + hi) / 2
		less, greater, equal := 0, 0, 0
		below, above := lo, hi
		for _, v := range m {
			switch {
			case v < guess:
				less++
				below = max(below, v)
			case v > guess:
				greater++
				above = min(above, v)
			default:
				equal++
			}
		}
		switch {
		case less > half || greater > half:
			if less > greater {
				hi = below
			} else {
				lo = above
			}
		case less >= half:
			return below
		case less+equal >= half:
			return guess
		default:
			return above
		}
	}
}

// shrinker takes a picture row by row and keeps it averaged to at most pdqMaxDim a side.
type shrinker struct {
	w, h, kx, ky, cols, rows int
	sum                      []float64
}

func newShrinker(w, h int) *shrinker {
	k := func(n int) int { return (n + pdqMaxDim - 1) / pdqMaxDim }
	s := &shrinker{w: w, h: h, kx: k(w), ky: k(h)}
	s.cols, s.rows = (w+s.kx-1)/s.kx, (h+s.ky-1)/s.ky
	s.sum = make([]float64, s.cols*s.rows)
	return s
}

func (s *shrinker) add(x, y int, luma float32) { s.sum[y/s.ky*s.cols+x/s.kx] += float64(luma) }

func (s *shrinker) hash() (pictureHash, error) {
	luma := make([]float32, len(s.sum))
	for i := range luma {
		x, y := i%s.cols, i/s.cols
		cells := (min((x+1)*s.kx, s.w) - x*s.kx) * (min((y+1)*s.ky, s.h) - y*s.ky)
		luma[i] = float32(s.sum[i] / float64(cells))
	}
	return pdq(luma, s.rows, s.cols)
}

func hashableSize(w, h int, maxPx int64) error {
	if w < pdqMinDim || h < pdqMinDim {
		return errTooSmallToHash
	}
	if int64(w) > maxPx/int64(h) {
		return fmt.Errorf("picture is %d x %d", w, h)
	}
	return nil
}

// hashNetpbm hashes the binary PBM, PGM or PPM file poppler's tools write.
func hashNetpbm(path string, maxPx int64) (pictureHash, error) {
	f, err := os.Open(path)
	if err != nil {
		return pictureHash{}, err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 1<<20)
	kind := make([]byte, 2)
	if _, err := io.ReadFull(r, kind); err != nil {
		return pictureHash{}, err
	}
	channels := map[string]int{"P4": 0, "P5": 1, "P6": 3}
	ch, known := channels[string(kind)]
	if !known {
		return pictureHash{}, fmt.Errorf("not a netpbm picture: %q", kind)
	}
	fields := []int{0, 0, 255}
	want := fields
	if ch == 0 {
		want = fields[:2]
	}
	for i := range want {
		if want[i], err = netpbmNumber(r); err != nil {
			return pictureHash{}, err
		}
	}
	w, h := fields[0], fields[1]
	if fields[2] != 255 {
		return pictureHash{}, fmt.Errorf("netpbm maximum is %d", fields[2])
	}
	if err := hashableSize(w, h, maxPx); err != nil {
		return pictureHash{}, err
	}
	s := newShrinker(w, h)
	row := make([]byte, max(w*ch, (w+7)/8))
	for y := range h {
		if _, err := io.ReadFull(r, row); err != nil {
			return pictureHash{}, fmt.Errorf("picture ends at row %d of %d: %w", y, h, err)
		}
		for x := range w {
			switch ch {
			case 0:
				if row[x/8]>>(7-x%8)&1 == 0 { // a set bit is black
					s.add(x, y, 255)
				}
			case 1:
				s.add(x, y, float32(row[x]))
			default:
				s.add(x, y, lumaOf(row[3*x], row[3*x+1], row[3*x+2]))
			}
		}
	}
	return s.hash()
}

// netpbmNumber reads one header number and the single space that ends it.
func netpbmNumber(r *bufio.Reader) (int, error) {
	n, digits := 0, 0
	for {
		c, err := r.ReadByte()
		switch {
		case err != nil:
			return 0, err
		case c >= '0' && c <= '9' && digits < 9:
			n = n*10 + int(c-'0')
			digits++
		case c != ' ' && c != '\n' && c != '\t' && c != '\r':
			return 0, fmt.Errorf("netpbm header holds %q", c)
		case digits > 0:
			return n, nil
		}
	}
}

// hashJPEG hashes a whole JPEG file.
func hashJPEG(path string, maxPx int64) (pictureHash, error) {
	f, err := os.Open(path)
	if err != nil {
		return pictureHash{}, err
	}
	defer f.Close()
	cfg, err := jpeg.DecodeConfig(f)
	if err != nil {
		return pictureHash{}, err
	}
	if err := hashableSize(cfg.Width, cfg.Height, maxPx); err != nil {
		return pictureHash{}, err
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return pictureHash{}, err
	}
	img, err := jpeg.Decode(bufio.NewReader(f))
	if err != nil {
		return pictureHash{}, err
	}
	b := img.Bounds()
	s := newShrinker(b.Dx(), b.Dy())
	for y := range s.h {
		for x := range s.w {
			switch m := img.(type) {
			case *image.YCbCr:
				c := m.YCbCrAt(b.Min.X+x, b.Min.Y+y)
				s.add(x, y, lumaOf(color.YCbCrToRGB(c.Y, c.Cb, c.Cr)))
			case *image.Gray:
				s.add(x, y, float32(m.GrayAt(b.Min.X+x, b.Min.Y+y).Y))
			default:
				c := color.NRGBAModel.Convert(m.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA)
				s.add(x, y, lumaOf(c.R, c.G, c.B))
			}
		}
	}
	return s.hash()
}
