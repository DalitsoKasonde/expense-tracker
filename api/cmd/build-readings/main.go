// build-readings makes the files in internal/readings/data. It is run by hand,
// for new years or a change to the reflections, and never by the server.
//
//	go run ./cmd/build-readings -sources DIR -from 2026-12-30 -to 2028-12-31
//
// DIR holds what it is made from:
//
//   - calendar/YEAR.json and calendar/weekdays/SECTION.json, the days and their
//     citations, from github.com/Liturgical-Calendar/LiturgicalCalendarAPI
//     (Apache 2.0): the General Roman Calendar asked for with
//     epiphany=JAN6&ascension=THURSDAY&corpus_christi=THURSDAY&year_type=CIVIL,
//     and jsondata/sourcedata/rite/roman/lectionary/feriale_*/en.json.
//   - bible/*.usfm, the World English Bible (Catholic), in the public domain,
//     from ebible.org/Scriptures/eng-web-c_usfm.zip.
//   - VerseMap.xml, from github.com/openscriptures/morphhb (CC BY 4.0).
//
// The words read at Mass come from translations whose owners do not allow this.
// The citations are the same; the text is the World English Bible, unaltered.
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/readings"
)

type event struct {
	Key     string          `json:"event_key"`
	Name    string          `json:"name"`
	Grade   int             `json:"grade"`
	Date    string          `json:"date"`
	Vigil   bool            `json:"is_vigil_mass"`
	Sources json.RawMessage `json:"readings"`
}

type citations map[string]string

const memorial = 3

// ownReadings are the memorials whose own readings must be used. On any other,
// the day's are read, and the saint's are only a choice the priest may make.
var ownReadings = map[string][]string{
	"MaryMotherChurch":     {"first_reading", "responsorial_psalm", "gospel"},
	"StsTimothyTitus":      {"first_reading", "responsorial_psalm"},
	"StBarnabasAp":         {"first_reading", "responsorial_psalm"},
	"StMartha":             {"gospel"},
	"BeheadingJohnBaptist": {"gospel"},
	"OurLadyOfSorrows":     {"gospel"},
	"GuardianAngels":       {"gospel"},
	"ImmaculateHeart":      {"gospel"},
}

var parts = []struct{ key, title string }{
	{"palm_gospel", "Gospel at the procession"},
	{"first_reading", "First reading"}, {"responsorial_psalm", "Psalm"},
	{"second_reading", "Second reading"}, {"responsorial_psalm_2", "Psalm"},
	{"third_reading", "Third reading"}, {"responsorial_psalm_3", "Psalm"},
	{"fourth_reading", "Fourth reading"}, {"responsorial_psalm_4", "Psalm"},
	{"fifth_reading", "Fifth reading"}, {"responsorial_psalm_5", "Psalm"},
	{"sixth_reading", "Sixth reading"}, {"responsorial_psalm_6", "Psalm"},
	{"seventh_reading", "Seventh reading"}, {"responsorial_psalm_7", "Psalm"},
	{"epistle", "Epistle"}, {"responsorial_psalm_epistle", "Psalm"},
	{"gospel", "Gospel"},
}

func main() {
	log.SetFlags(0)
	sources := flag.String("sources", "", "the folder of source files")
	out := flag.String("out", "internal/readings/data", "where to write")
	themes := flag.String("reflections", "cmd/build-readings/reflections.json", "the reflections, by Gospel")
	from := flag.String("from", "", "first date")
	to := flag.String("to", "", "last date")
	flag.Parse()
	if err := build(*sources, *out, *themes, *from, *to); err != nil {
		log.Fatal(err)
	}
}

func build(sources, out, reflectionsFile, from, to string) error {
	first, err := time.Parse(time.DateOnly, from)
	if err != nil {
		return err
	}
	last, err := time.Parse(time.DateOnly, to)
	if err != nil {
		return err
	}
	text, err := readBible(filepath.Join(sources, "bible"), filepath.Join(sources, "VerseMap.xml"))
	if err != nil {
		return err
	}
	var reflections map[string]readings.Reflection
	if err := readJSON(reflectionsFile, &reflections); err != nil {
		return err
	}
	calendar, err := readCalendar(filepath.Join(sources, "calendar"), first.Year(), last.Year())
	if err != nil {
		return err
	}

	var problems []error
	used := map[string]bool{}
	months := map[string][]readings.Day{}
	for date := first; !date.After(last); date = date.AddDate(0, 0, 1) {
		name, cited, err := calendar.on(date)
		if err != nil {
			problems = append(problems, err)
			continue
		}
		day := readings.Day{Date: date.Format(time.DateOnly), Name: name}
		for _, part := range parts {
			citation := firstChoice(cited[part.key])
			if citation == "" {
				continue
			}
			passage, err := text.passage(citation)
			if err != nil {
				problems = append(problems, fmt.Errorf("%s: %w", day.Date, err))
				continue
			}
			title := part.title
			if title == "Psalm" && !strings.HasPrefix(citation, "Psalm") {
				title = "Canticle"
			}
			day.Readings = append(day.Readings, readings.Reading{Title: title, Reference: citation, Text: passage})
		}
		gospel := firstChoice(cited["gospel"])
		if reflection, ok := reflections[gospel]; ok {
			day.Reflection = &reflection
			used[gospel] = true
		} else {
			problems = append(problems, fmt.Errorf("%s: no reflection for %q", day.Date, gospel))
		}
		months[date.Format("2006-01")] = append(months[date.Format("2006-01")], day)
	}
	for gospel := range reflections {
		if !used[gospel] {
			problems = append(problems, fmt.Errorf("the reflection for %q is never used", gospel))
		}
	}
	if len(problems) > 0 {
		return errors.Join(problems...)
	}
	for month, days := range months {
		if err := writeMonth(filepath.Join(out, month+".json.gz"), days); err != nil {
			return err
		}
	}
	return nil
}

func writeMonth(file string, days []readings.Day) error {
	var packed bytes.Buffer
	writer, err := gzip.NewWriterLevel(&packed, gzip.BestCompression)
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(writer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(days); err != nil {
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	return os.WriteFile(file, packed.Bytes(), 0o644)
}

func readJSON(file string, into any) error {
	source, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(source, into); err != nil {
		return fmt.Errorf("%s: %w", file, err)
	}
	return nil
}

var gap = regexp.MustCompile(`:\s+`)

// firstChoice is the reading to show where a lectionary offers several. The
// first is the full one, or the one for every year.
func firstChoice(citation string) string {
	citation = gap.ReplaceAllString(strings.TrimSpace(strings.Split(citation, "|")[0]), ":")
	if full, ok := completed[citation]; ok {
		return full
	}
	return citation
}

type calendar struct {
	days     map[string][]event
	weekdays map[string]map[string]json.RawMessage
}

func readCalendar(folder string, first, last int) (*calendar, error) {
	c := &calendar{days: map[string][]event{}, weekdays: map[string]map[string]json.RawMessage{}}
	for year := first; year <= last; year++ {
		var file struct {
			Events []event `json:"litcal"`
		}
		if err := readJSON(filepath.Join(folder, fmt.Sprintf("%d.json", year)), &file); err != nil {
			return nil, err
		}
		for _, found := range file.Events {
			date := found.Date[:len(time.DateOnly)]
			if !found.Vigil && strings.HasPrefix(date, fmt.Sprint(year)) {
				c.days[date] = append(c.days[date], found)
			}
		}
	}
	files, err := filepath.Glob(filepath.Join(folder, "weekdays", "*.json"))
	if err != nil || len(files) == 0 {
		return nil, fmt.Errorf("no weekday readings in %s: %v", folder, err)
	}
	for _, name := range files {
		var section map[string]json.RawMessage
		if err := readJSON(name, &section); err != nil {
			return nil, err
		}
		c.weekdays[strings.TrimSuffix(filepath.Base(name), ".json")] = section
	}
	return c, nil
}

// on gives the day's name and the citations of its readings.
func (c *calendar) on(date time.Time) (string, citations, error) {
	key := date.Format(time.DateOnly)
	var day *event
	for i, found := range c.days[key] {
		switch {
		// The morning's Mass on Holy Thursday is the bishop's, in the cathedral.
		case found.Key == "HolyThursChrism":
			continue
		// An optional memorial gives way to the weekday it falls on.
		case found.Grade > 0 && found.Grade < memorial:
			continue
		}
		if day == nil || found.Grade > day.Grade {
			day = &c.days[key][i]
		}
	}
	if day == nil {
		return "", nil, fmt.Errorf("%s: nothing in the calendar", key)
	}
	cited, err := readCitations(day.Sources, "")
	if err != nil {
		return "", nil, fmt.Errorf("%s: %w", key, err)
	}
	if day.Grade == memorial {
		weekday, err := c.weekday(date)
		if err != nil {
			return "", nil, err
		}
		for _, part := range ownReadings[day.Key] {
			weekday[part] = cited[part]
		}
		cited = weekday
	}
	if psalm, ok := psalmOn[day.Key]; ok {
		cited["responsorial_psalm"] = psalm
	}
	return day.Name, cited, nil
}

var inWeek = regexp.MustCompile(`^(OrdWeekday|LentWeekday|AdventWeekday|EasterWeekday)(\d+)[A-Z][a-z]+day$`)

// weekday gives the readings a memorial stands in front of. The calendar leaves
// them out, so the week is taken from another day in it.
func (c *calendar) weekday(date time.Time) (citations, error) {
	var keys []string
	switch {
	case date.Month() == time.December && date.Day() >= 17 && date.Day() <= 24:
		keys = append(keys, fmt.Sprintf("AdventWeekdayDec%d", date.Day()))
	case date.Month() == time.January && date.Day() == 2:
		keys = append(keys, "ChristmasWeekdayJan2")
	default:
		monday := date.AddDate(0, 0, -(int(date.Weekday())+6)%7)
		for i := range 6 {
			for _, found := range c.days[monday.AddDate(0, 0, i).Format(time.DateOnly)] {
				if match := inWeek.FindStringSubmatch(found.Key); match != nil {
					keys = append(keys, match[1]+match[2]+date.Weekday().String())
				}
			}
		}
	}
	// Weekdays in Ordinary Time have a first reading for odd years and another
	// for even ones.
	skip := "feriale_per_annum_I"
	if date.Year()%2 == 1 {
		skip = "feriale_per_annum_II"
	}
	for _, key := range keys {
		for section, days := range c.weekdays {
			if source, ok := days[key]; ok && section != skip {
				return readCitations(source, sundayYear(date))
			}
		}
	}
	return nil, fmt.Errorf("%s: cannot tell which weekday it is", date.Format(time.DateOnly))
}

// sundayYear is only needed for memorials, none of which falls between the
// start of Advent and the new year on a day whose readings depend on it.
func sundayYear(date time.Time) string {
	return [...]string{"year_c", "year_a", "year_b"}[date.Year()%3]
}

// readCitations flattens a day that has several Masses to the one most people
// go to: Christmas and Easter during the day, and the first set for All Souls.
func readCitations(source json.RawMessage, year string) (citations, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(source, &fields); err != nil {
		return nil, err
	}
	for _, choice := range []string{"day", "schema_one", year} {
		if inner, ok := fields[choice]; ok {
			return readCitations(inner, year)
		}
	}
	cited := citations{}
	for name, value := range fields {
		var citation string
		if err := json.Unmarshal(value, &citation); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		cited[name] = citation
	}
	return cited, nil
}
