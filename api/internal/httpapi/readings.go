package httpapi

import (
	"net/http"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/readings"
)

type dailyReadings struct {
	// Date is the day asked about, so that a copy kept on a device can tell
	// that it is yesterday's.
	Date string `json:"date"`
	// On is whether this person wants the readings at all.
	On bool `json:"on"`
	// Day is missing when the readings do not reach this date.
	Day *readings.Day `json:"day"`
}

func (s *Server) dailyReadings(r *http.Request, userID, _ string) (any, error) {
	now := dashboardAsOf(s.now())
	answer := dailyReadings{Date: now.Format(time.DateOnly)}
	preferences, err := s.userPreferences.GetOrCreate(r.Context(), userID)
	if err != nil || !preferences.DailyReadings {
		return answer, err
	}
	answer.On = true
	answer.Day, err = readings.On(now)
	return answer, err
}
