// Package readings holds the Catholic Mass readings for each day.
//
// They are carried inside the program rather than fetched, so that Today does
// not depend on another website, and nobody else learns who opened them. The
// files in data/ are made by cmd/build-readings, which says where they are from.
package readings

import (
	"compress/gzip"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"time"
)

type Reading struct {
	// Title is its place in the Mass: First reading, Psalm, Gospel.
	Title string `json:"title"`
	// Reference is numbered as Catholic lectionaries number it, which in some
	// books is not how the World English Bible does.
	Reference string `json:"reference"`
	// Text is paragraphs. A line break inside one is a line of verse.
	Text []string `json:"text"`
}

// Reflection is written for the app. It is not Scripture, nor the Church's.
type Reflection struct {
	Theme string `json:"theme"`
	Text  string `json:"text"`
}

type Day struct {
	Date string `json:"date"`
	// Name is the day in the Church's calendar.
	Name       string      `json:"name"`
	Readings   []Reading   `json:"readings"`
	Reflection *Reflection `json:"reflection,omitempty"`
}

//go:embed data
var data embed.FS

// On returns the readings for a date, or nil when the date is outside the files.
//
// One month is unpacked each time and then let go: the server is small, and a
// month takes about as long to unpack as a query takes to run.
func On(date time.Time) (*Day, error) {
	file, err := data.Open("data/" + date.Format("2006-01") + ".json.gz")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	unpacked, err := gzip.NewReader(file)
	if err != nil {
		return nil, fmt.Errorf("unpack readings: %w", err)
	}
	var days []Day
	if err := json.NewDecoder(unpacked).Decode(&days); err != nil {
		return nil, fmt.Errorf("read readings: %w", err)
	}
	for _, day := range days {
		if day.Date == date.Format(time.DateOnly) {
			return &day, nil
		}
	}
	return nil, nil
}
