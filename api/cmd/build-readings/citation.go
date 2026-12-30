package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// rewritten are citations whose own numbering this Bible does not share. Each
// was compared by hand.
var rewritten = map[string]string{
	"Esther C:12, 14-16, 23-25":  "Esther 4:29, 31-33, 40-42",
	"Sirach 36:1-2a, 5-6, 13-19": "Sirach 36:1-2, 5-6, 11-17",
	"Sirach 3:17-18, 20, 28-29":  "Sirach 3:17-18, 20, 29-30",
}

// completed are citations that name a whole psalm where only part is read.
var completed = map[string]string{
	"Psalm 2":   "Psalm 2:7-8, 10-12",
	"Psalm 19":  "Psalm 19:2-3, 4-5",
	"Psalm 23":  "Psalm 23:1-3a, 4, 5, 6",
	"Psalm 40":  "Psalm 40:7-8a, 8b-9, 10, 11",
	"Psalm 89":  "Psalm 89:2-3, 6-7, 16-17",
	"Psalm 113": "Psalm 113:1-8",
	"Psalm 139": "Psalm 139:1-3, 13-15",
}

// psalmOn is for the same thing where two days read different parts of one.
var psalmOn = map[string]string{
	"DayAfterEpiphanyJan8": "Psalm 72:1-2, 3-4, 7-8",
	"DayAfterEpiphanyJan9": "Psalm 72:1-2, 10, 12-13",
}

type span struct{ from, to place }

var (
	bookName = regexp.MustCompile(`^((?:[123] )?[A-Z][A-Za-z]*(?: of Songs)?) ?(.*)$`)
	verseRef = regexp.MustCompile(`^(?:(\d+):)?(\d+)[a-z]*$`)
	oneBook  = map[string]bool{"PHM": true, "2JN": true, "3JN": true, "JUD": true, "OBA": true}
	tidy     = strings.NewReplacer("–", "-", "—", "-", " and ", ", ", ": ", ":", " - ", "-")
)

// parseCitation reads "2 Samuel 18:9-10, 14b, 30-32; 19:1-3" into the verses it
// names. Letters mark part of a verse; the whole verse is shown, because where
// a part begins depends on the translation.
func (b *bible) parseCitation(citation string) ([]span, error) {
	if other, ok := rewritten[citation]; ok {
		citation = other
	}
	var spans []span
	var book string
	chapter := 0
	for _, part := range strings.Split(tidy.Replace(citation), ";") {
		part = strings.TrimSpace(part)
		if named := bookName.FindStringSubmatch(part); named != nil {
			if book = bookCodes[named[1]]; book == "" {
				return nil, fmt.Errorf("%q: unknown book", citation)
			}
			part, chapter = named[2], 0
			if oneBook[book] {
				chapter = 1
			}
		}
		if whole, err := strconv.Atoi(part); err == nil && chapter == 0 {
			// Psalm 117 is two verses. Any other is a citation left unfinished.
			if citation != "Psalm 117" {
				return nil, fmt.Errorf("%q: names no verses", citation)
			}
			spans = append(spans, span{place{book, whole, 1}, place{book, whole, b.last[place{book, whole, 0}]}})
			continue
		}
		for _, item := range strings.Split(part, ",") {
			ends := strings.Split(strings.TrimSpace(item), "-")
			var found []place
			for _, end := range ends {
				match := verseRef.FindStringSubmatch(strings.TrimSpace(end))
				if match == nil || len(ends) > 2 {
					return nil, fmt.Errorf("%q: cannot read %q", citation, item)
				}
				if match[1] != "" {
					chapter, _ = strconv.Atoi(match[1])
				}
				verse, _ := strconv.Atoi(match[2])
				found = append(found, place{book, chapter, verse})
			}
			spans = append(spans, span{found[0], found[len(found)-1]})
		}
	}
	return spans, nil
}

// lookUp finds one verse as a lectionary numbers it.
func (b *bible) lookUp(at place) []place {
	if to, ok := b.moved[at]; ok {
		return to
	}
	return []place{at}
}

// chapterEnd is the last verse of a chapter as a lectionary numbers it, which
// can be past the last one here, or short of it.
func (b *bible) chapterEnd(book string, chapter int) int {
	end := b.last[place{book, chapter, 0}]
	for {
		if _, ok := b.moved[place{book, chapter, end + 1}]; !ok {
			break
		}
		end++
	}
	// Verses at the end that the lectionary counts in the next chapter.
	taken := map[place]bool{}
	for verse := 1; verse <= 60; verse++ {
		for _, to := range b.moved[place{book, chapter + 1, verse}] {
			taken[to] = true
		}
	}
	for end > 0 && taken[place{book, chapter, end}] {
		if _, own := b.moved[place{book, chapter, end}]; own {
			break
		}
		end--
	}
	return end
}

func (b *bible) passage(citation string) ([]string, error) {
	spans, err := b.parseCitation(citation)
	if err != nil {
		return nil, err
	}
	var text strings.Builder
	seen := map[place]bool{}
	for _, part := range spans {
		start := true
		for at := part.from; ; {
			if at.verse > b.chapterEnd(at.book, at.chapter) {
				if at.chapter >= part.to.chapter {
					return nil, fmt.Errorf("%q: %v is past the end of its chapter", citation, at)
				}
				at = place{at.book, at.chapter + 1, 1}
			}
			for _, to := range b.lookUp(at) {
				if seen[to] {
					continue
				}
				seen[to] = true
				pieces := b.verses[to]
				// Numbered here, but left empty as absent from the oldest copies.
				if len(pieces) == 0 && to.verse > b.last[place{to.book, to.chapter, 0}] {
					return nil, fmt.Errorf("%q: there is no %v", citation, to)
				}
				for _, piece := range pieces {
					before := piece.before
					switch {
					case text.Len() == 0:
						before = ""
					case start:
						before = "\n\n"
					case before == "":
						before = " "
					}
					text.WriteString(before + piece.text)
					start = false
				}
			}
			if at == part.to {
				break
			}
			at.verse++
			if at.chapter > part.to.chapter {
				return nil, fmt.Errorf("%q: ran past %v", citation, part.to)
			}
		}
	}
	if text.Len() == 0 {
		return nil, fmt.Errorf("%q: no text", citation)
	}
	return strings.Split(text.String(), "\n\n"), nil
}
