package main

import (
	"bytes"
	"fmt"
	"os"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
)

// textInFilter pins the import filter of each text extension, so LibreOffice never sniffs the content
// and opens a renamed document of another type. The generated HTML opens as a Writer document, so it
// is paginated and exported like every other document rather than as a web page. The csv options are
// comma, double quote, UTF-8, from line 1, and token 13 (import as formulas) false: a cell starting
// with = stays text, so WEBSERVICE and the like never run.
var textInFilter = map[string]string{
	"txt": "Text",
	"csv": "Text - txt - csv (StarCalc):44,34,76,1,,0,false,false,false,false,false,,false",
	"md":  "HTML (StarWriter)",
}

const htmlHead = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title></title>
<style>
body { font-family: "Liberation Sans", sans-serif; font-size: 11pt; }
pre, code { font-family: "Liberation Mono", monospace; }
table { border-collapse: collapse; }
th, td { border: 1px solid #888888; padding: 3px; }
blockquote { margin-left: 1em; color: #555555; }
</style></head><body>
`

const htmlTail = "</body></html>\n"

// markdownHTML renders markdown to a complete HTML document. Raw HTML in the source is never passed
// through (goldmark's default; WithUnsafe is not set), unsafe link schemes are dropped by goldmark, and
// images are replaced by their alt text so LibreOffice has nothing to fetch.
func markdownHTML(src []byte) ([]byte, error) {
	md := goldmark.New(goldmark.WithExtensions(extension.GFM))
	doc := md.Parser().Parse(text.NewReader(src))
	dropImages(doc)
	var buf bytes.Buffer
	buf.WriteString(htmlHead)
	if err := md.Renderer().Render(&buf, src, doc); err != nil {
		return nil, err
	}
	buf.WriteString(htmlTail)
	return buf.Bytes(), nil
}

// dropImages replaces every image node with its children (the alt text).
func dropImages(doc ast.Node) {
	var images []*ast.Image
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if img, ok := n.(*ast.Image); ok && entering {
			images = append(images, img)
		}
		return ast.WalkContinue, nil
	})
	for _, img := range images {
		parent := img.Parent()
		for c := img.FirstChild(); c != nil; {
			next := c.NextSibling()
			parent.InsertBefore(parent, img, c)
			c = next
		}
		parent.RemoveChild(parent, img)
	}
}

// markdownToHTMLFile writes the HTML for the markdown file at src to dst.
func markdownToHTMLFile(src, dst string) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	out, err := markdownHTML(b)
	if err != nil {
		return fmt.Errorf("markdown: %w", err)
	}
	return os.WriteFile(dst, out, 0o600)
}
