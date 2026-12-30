package readings

import (
	"strings"
	"testing"
	"time"
)

func on(t *testing.T, date string) *Day {
	t.Helper()
	parsed, err := time.Parse(time.DateOnly, date)
	if err != nil {
		t.Fatal(err)
	}
	day, err := On(parsed)
	if err != nil {
		t.Fatal(date, err)
	}
	return day
}

func TestEveryDayHasItsReadingsAndAThemeToTheEndOf2028(t *testing.T) {
	for date := time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC); date.Year() < 2029; date = date.AddDate(0, 0, 1) {
		day := on(t, date.Format(time.DateOnly))
		if day == nil {
			t.Fatalf("%s is missing", date.Format(time.DateOnly))
		}
		if day.Name == "" || day.Reflection == nil || day.Reflection.Theme == "" || day.Reflection.Text == "" {
			t.Errorf("%s has no name or no theme", day.Date)
		}
		if last := day.Readings[len(day.Readings)-1]; len(day.Readings) < 3 || last.Title != "Gospel" {
			t.Errorf("%s has %d readings and ends with %s", day.Date, len(day.Readings), last.Title)
		}
		for _, reading := range day.Readings {
			if text := strings.Join(reading.Text, ""); len(text) < 40 || strings.ContainsAny(text, `\|*`) {
				t.Errorf("%s: %s is %q", day.Date, reading.Reference, text)
			}
		}
	}
}

func TestADateOutsideTheFilesHasNoReadingsRatherThanAnError(t *testing.T) {
	for _, date := range []string{"2026-12-29", "2030-01-01"} {
		if day := on(t, date); day != nil {
			t.Errorf("%s answers with %s", date, day.Name)
		}
	}
}

// Lectionaries number these as the Hebrew does, and this Bible does not. Taken
// at face value each citation finds a real verse, but the wrong one.
func TestReadingsNumberedDifferentlyAreTheRightVerses(t *testing.T) {
	for _, want := range []struct{ date, reference, opening string }{
		{"2027-01-01", "Psalm 67:2-3, 5, 6, 8", "May God be merciful to us"},
		{"2027-02-10", "Psalm 51:3-4, 5-6ab, 12-13, 14 and 17", "Have mercy on me, God"},
		{"2027-02-18", "Esther C:12, 14-16, 23-25", "And queen Esther took refuge in the Lord"},
		{"2027-05-26", "Sirach 36:1-2a, 5-6, 13-19", "Have mercy upon us, O Lord"},
		{"2027-11-22", "Daniel 3:52, 53, 54, 55, 56", "“Blessed are you, O Lord, you God of our fathers"},
		{"2027-10-09", "Joel 4:12-21", "“Let the nations arouse themselves"},
	} {
		found := false
		for _, reading := range on(t, want.date).Readings {
			if reading.Reference == want.reference {
				found = true
				if !strings.HasPrefix(reading.Text[0], want.opening) {
					t.Errorf("%s opens %q", want.reference, reading.Text[0])
				}
			}
		}
		if !found {
			t.Errorf("%s does not have %s: %+v", want.date, want.reference, references(on(t, want.date)))
		}
	}
}

func references(day *Day) (all []string) {
	for _, reading := range day.Readings {
		all = append(all, reading.Reference)
	}
	return all
}

func TestAnOrdinaryMemorialKeepsTheWeekdaysReadings(t *testing.T) {
	for date, want := range map[string]string{
		"2027-01-28": "Hebrews 10:19-25, Psalm 24:1-2, 3-4ab, 5-6, Mark 4:21-25", // Thomas Aquinas
		"2027-09-15": "John 19:25-27",                                            // Our Lady of Sorrows has a Gospel of her own
		"2027-03-25": "John 13:1-15",                                             // Holy Thursday in the evening, not the bishop's Mass
	} {
		if got := strings.Join(references(on(t, date)), ", "); !strings.HasSuffix(got, want) {
			t.Errorf("%s reads %s, want %s", date, got, want)
		}
	}
}

func TestFeastsKeepTheirOwnDaysInTheGeneralCalendar(t *testing.T) {
	for date, want := range map[string]string{
		"2027-01-06": "The Epiphany of the Lord",
		"2027-05-06": "The Ascension of the Lord",
		"2028-01-06": "The Epiphany of the Lord",
		"2028-05-25": "The Ascension of the Lord",
	} {
		if got := on(t, date).Name; got != want {
			t.Errorf("%s is %q, want %q", date, got, want)
		}
	}
	for date, gospel := range map[string]string{"2027-05-27": "Mark 14:12-16, 22-26", "2028-06-15": "Luke 9:11b-17"} {
		if got := references(on(t, date)); got[len(got)-1] != gospel {
			t.Errorf("Corpus Christi, %s, reads %v", date, got)
		}
	}
}
