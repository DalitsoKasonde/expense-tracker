package main

import (
	"encoding/xml"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type place struct {
	book           string
	chapter, verse int
}

// piece is a stretch of one verse, and what comes before it.
type piece struct {
	before string // "" for none, "\n" for a new line of verse, "\n\n" for a paragraph
	text   string
}

type bible struct {
	verses map[place][]piece
	last   map[place]int // the last verse of a chapter, under verse 0
	// moved maps a verse as lectionaries number it to where this Bible has it.
	moved map[place][]place
}

var bookCodes = map[string]string{
	"Genesis": "GEN", "Exodus": "EXO", "Leviticus": "LEV", "Numbers": "NUM", "Deuteronomy": "DEU", "Joshua": "JOS", "Judges": "JDG", "Ruth": "RUT",
	"1 Samuel": "1SA", "2 Samuel": "2SA", "1 Kings": "1KI", "2 Kings": "2KI", "1 Chronicles": "1CH", "2 Chronicles": "2CH", "Ezra": "EZR", "Nehemiah": "NEH",
	"Tobit": "TOB", "Judith": "JDT", "Esther": "ESG", "1 Maccabees": "1MA", "2 Maccabees": "2MA", "Job": "JOB", "Psalm": "PSA", "Proverbs": "PRO",
	"Ecclesiastes": "ECC", "Song of Songs": "SNG", "Wisdom": "WIS", "Sirach": "SIR", "Isaiah": "ISA", "Jeremiah": "JER", "Lamentations": "LAM", "Baruch": "BAR",
	"Ezekiel": "EZK", "Daniel": "DAG", "Hosea": "HOS", "Joel": "JOL", "Amos": "AMO", "Obadiah": "OBA", "Jonah": "JON", "Micah": "MIC", "Nahum": "NAM",
	"Habakkuk": "HAB", "Zephaniah": "ZEP", "Haggai": "HAG", "Zechariah": "ZEC", "Malachi": "MAL", "Matthew": "MAT", "Mark": "MRK", "Luke": "LUK", "John": "JHN",
	"Acts": "ACT", "Romans": "ROM", "1 Corinthians": "1CO", "2 Corinthians": "2CO", "Galatians": "GAL", "Ephesians": "EPH", "Philippians": "PHP",
	"Colossians": "COL", "1 Thessalonians": "1TH", "2 Thessalonians": "2TH", "1 Timothy": "1TI", "2 Timothy": "2TI", "Titus": "TIT", "Philemon": "PHM",
	"Hebrews": "HEB", "James": "JAS", "1 Peter": "1PE", "2 Peter": "2PE", "1 John": "1JN", "2 John": "2JN", "3 John": "3JN", "Jude": "JUD", "Revelation": "REV",
}

// hebrewBooks are the verse map's names for the books it covers.
var hebrewBooks = map[string]string{
	"Gen": "GEN", "Exod": "EXO", "Lev": "LEV", "Num": "NUM", "Deut": "DEU", "Josh": "JOS", "Judg": "JDG", "1Sam": "1SA", "2Sam": "2SA", "1Kgs": "1KI", "2Kgs": "2KI",
	"1Chr": "1CH", "2Chr": "2CH", "Neh": "NEH", "Job": "JOB", "Ps": "PSA", "Eccl": "ECC", "Song": "SNG", "Isa": "ISA", "Jer": "JER", "Ezek": "EZK", "Dan": "DAG",
	"Hos": "HOS", "Joel": "JOL", "Jonah": "JON", "Mic": "MIC", "Nah": "NAM", "Zech": "ZEC", "Mal": "MAL",
}

var (
	notes    = regexp.MustCompile(`(?s)\\(f|x) .*?\\(f|x)\*`)
	words    = regexp.MustCompile(`\\\+?w ([^|\\]*)(\|[^\\]*)?\\\+?w\*`)
	selah    = regexp.MustCompile(`(?s)\\qs .*?\\qs\*`)
	inline   = regexp.MustCompile(`\\\+?(wj|wh|bk|nb)\*?`)
	marker   = regexp.MustCompile(`\\([a-z]+[0-9]?)\s*`)
	spaces   = regexp.MustCompile(`\s+`)
	number   = regexp.MustCompile(`^(\d+)\s*`)
	headings = map[string]bool{"d": true, "sp": true, "id": true, "ide": true, "h": true, "toc1": true, "toc2": true, "toc3": true, "mt1": true, "mt2": true, "mt3": true, "ip": true, "is1": true, "ms1": true, "s1": true, "ili": true, "cl": true}
)

func readBible(folder, verseMap string) (*bible, error) {
	b := &bible{verses: map[place][]piece{}, last: map[place]int{}, moved: map[place][]place{}}
	files, err := filepath.Glob(filepath.Join(folder, "*.usfm"))
	if err != nil {
		return nil, err
	}
	for _, file := range files {
		source, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		code := strings.SplitN(filepath.Base(file), "-", 2)[1][:3]
		b.readBook(code, string(source))
	}
	if len(b.verses) < 35000 {
		return nil, fmt.Errorf("only %d verses found in %s", len(b.verses), folder)
	}
	return b, b.readVerseMap(verseMap)
}

func (b *bible) readBook(code, source string) {
	source = notes.ReplaceAllString(source, "")
	source = selah.ReplaceAllString(source, "")
	source = words.ReplaceAllString(source, "$1")
	source = inline.ReplaceAllString(source, "")
	at := place{book: code}
	before := ""
	marks := marker.FindAllStringSubmatchIndex(source, -1)
	for i, mark := range marks {
		name := source[mark[2]:mark[3]]
		end := len(source)
		if i+1 < len(marks) {
			end = marks[i+1][0]
		}
		text := source[mark[1]:end]
		switch {
		case headings[name]:
			continue
		case name == "c":
			at.chapter, _ = strconv.Atoi(number.FindStringSubmatch(text)[1])
			at.verse, before = 0, "\n\n"
			continue
		case name == "v":
			at.verse, _ = strconv.Atoi(number.FindStringSubmatch(text)[1])
			b.last[place{code, at.chapter, 0}] = at.verse
			text = number.ReplaceAllString(text, "")
		case strings.HasPrefix(name, "q") || name == "li1":
			if before != "\n\n" {
				before = "\n"
			}
		default:
			before = "\n\n"
		}
		text = strings.TrimSpace(spaces.ReplaceAllString(text, " "))
		if text == "" || at.verse == 0 {
			continue
		}
		b.verses[at] = append(b.verses[at], piece{before, text})
		before = ""
	}
}

// readVerseMap reads where the Hebrew numbering, which Catholic lectionaries
// follow, parts from the English. In most psalms the title is verse 1, so the
// verse a lectionary calls 2 is 1 here; get this wrong and the reading is
// silently the wrong lines.
func (b *bible) readVerseMap(file string) error {
	source, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var parsed struct {
		Books []struct {
			Verses []struct {
				Hebrew  string `xml:"wlc,attr"`
				English string `xml:"kjv,attr"`
				Type    string `xml:"type,attr"`
			} `xml:"verse"`
		} `xml:"book"`
	}
	if err := xml.Unmarshal(source, &parsed); err != nil {
		return err
	}
	read := func(id string) place {
		parts := strings.Split(id, ".")
		at := place{book: hebrewBooks[parts[0]]}
		at.chapter, _ = strconv.Atoi(parts[1])
		at.verse, _ = strconv.Atoi(parts[2])
		return at
	}
	for _, book := range parsed.Books {
		for _, verse := range book.Verses {
			if verse.Type != "full" {
				continue
			}
			from, to := read(verse.Hebrew), read(verse.English)
			switch {
			case from.book == "":
				return fmt.Errorf("unknown book in %s", verse.Hebrew)
			// The commandments, which lectionaries number as English Bibles do.
			case from.book == "EXO" && from.chapter == 20, from.book == "DEU" && from.chapter == 5:
			// The Greek Daniel's third chapter is longer, and numbered alike in both.
			case from.book == "DAG" && from.chapter == 3:
			default:
				b.moved[from] = []place{to}
			}
		}
	}
	for from, to := range map[place][]place{
		{"PSA", 13, 6}:  {{"PSA", 13, 5}, {"PSA", 13, 6}},
		{"ISA", 63, 19}: {{"ISA", 64, 1}}, // only ever read from its second half
		// This Bible puts the end of Romans after chapter 14.
		{"ROM", 16, 25}: {{"ROM", 14, 24}},
		{"ROM", 16, 26}: {{"ROM", 14, 25}},
		{"ROM", 16, 27}: {{"ROM", 14, 26}},
		{"2CO", 13, 12}: {{"2CO", 13, 12}, {"2CO", 13, 13}},
		{"2CO", 13, 13}: {{"2CO", 13, 14}},
	} {
		b.moved[from] = to
	}
	// The Song of the Three praises the same things in another order.
	for from, to := range map[int][]int{
		52: {52, 53}, 53: {54}, 54: {56}, 56: {57}, 57: {58}, 58: {60}, 60: {61}, 61: {62}, 62: {63}, 63: {64}, 64: {65},
		65: {66}, 66: {67}, 67: {71}, 69: {72}, 70: {72}, 71: {69}, 72: {70}, 77: {78}, 78: {77},
	} {
		at := place{"DAG", 3, from}
		b.moved[at] = nil
		for _, verse := range to {
			b.moved[at] = append(b.moved[at], place{"DAG", 3, verse})
		}
	}
	return nil
}
