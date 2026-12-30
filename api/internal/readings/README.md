# Readings of the day

`data/` holds the Catholic Mass readings, a file for each month, **from 30 December 2026 to
31 December 2028**. After that, Today says there are none until more are made.

- **Which readings:** the General Roman Calendar, with Epiphany on 6 January and Ascension and
  Corpus Christi on their Thursdays, from the [Liturgical Calendar API](https://github.com/Liturgical-Calendar/LiturgicalCalendarAPI)
  (Apache 2.0). It was asked once, when the files were made: the app itself
  never contacts it. Saints that are only in Zambia's own calendar are not in it.
- **The text:** the [World English Bible, Catholic edition](https://ebible.org/eng-web-c/), in the
  public domain. The translations read at Mass belong to others and may not be copied here.
- **Verse numbers:** matched with the verse map of the
  [Open Scriptures Hebrew Bible](https://github.com/openscriptures/morphhb) (CC BY 4.0) and
  corrections in `cmd/build-readings`.
- **Themes:** `cmd/build-readings/reflections.json`, one for each Gospel, written with AI for this
  app. To change one, edit it there and build again.

`cmd/build-readings/main.go` says how to build them and what it needs. It stops, and changes
nothing, if a verse cannot be found or a Gospel has no theme.
