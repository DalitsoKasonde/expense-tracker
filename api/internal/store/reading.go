package store

import (
	"context"
	"errors"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/news"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// maxReading is far more than anyone gets round to. A list that only grows is
// one nobody reads, and everything in it is sent at once.
const maxReading = 500

type ReadingItem struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// Empty for a book, or anything else that is not on a page.
	URL    string `json:"url"`
	Status string `json:"status"`
	// What was learned from it.
	Note       string     `json:"note"`
	FinishedAt *time.Time `json:"finishedAt"`
	CreatedAt  time.Time  `json:"createdAt"`
	UpdatedAt  time.Time  `json:"updatedAt"`
}

type ReadingInput struct {
	Title  *string `json:"title,omitempty"`
	URL    *string `json:"url,omitempty"`
	Status *string `json:"status,omitempty"`
	Note   *string `json:"note,omitempty"`
}

func (input *ReadingInput) check() error {
	if input.URL != nil && *input.URL != "" {
		link := news.Link(*input.URL)
		if link == "" {
			return invalid("the link must be a web address that starts with https:// or http://")
		}
		input.URL = &link
	}
	return errors.Join(
		checkText("title", input.Title, 300, true),
		checkText("url", input.URL, 2000, false),
		checkText("note", input.Note, 5000, false),
		checkChoice("status", input.Status, "to_read", "reading", "done"),
	)
}

// ReadingStore keeps what each person wants to read, and which news they follow.
type ReadingStore struct{ db *pgxpool.Pool }

func NewReadingStore(db *pgxpool.Pool) *ReadingStore { return &ReadingStore{db: db} }

const readingColumns = `id::text, title, url, status, note, finished_at, created_at, updated_at`

// Items has what is being read first, then what is waiting, then what was finished.
func (s *ReadingStore) Items(ctx context.Context, userID string) ([]ReadingItem, error) {
	rows, err := s.db.Query(ctx, `
		select `+readingColumns+` from reading_items where user_id = $1
		order by case status when 'reading' then 0 when 'to_read' then 1 else 2 end, coalesce(finished_at, created_at) desc, id
	`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ReadingItem])
}

func (s *ReadingStore) Item(ctx context.Context, userID, id string) (ReadingItem, error) {
	rows, err := s.db.Query(ctx, `select `+readingColumns+` from reading_items where user_id = $1 and id = $2`, userID, id)
	if err != nil {
		return ReadingItem{}, planningError(err)
	}
	item, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[ReadingItem])
	return item, planningError(err)
}

// Add answers with the one already there when the same link was saved before.
func (s *ReadingStore) Add(ctx context.Context, tx pgx.Tx, userID string, input ReadingInput) (string, error) {
	if input.Title == nil {
		return "", invalid("title is required")
	}
	if err := input.check(); err != nil {
		return "", err
	}
	// Counting and adding take turns, or two at once would both find room.
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('reading:' || $1::text, 0))`, userID); err != nil {
		return "", err
	}
	var id string
	err := tx.QueryRow(ctx, `select id::text from reading_items where user_id = $1 and url <> '' and md5(url) = md5($2::text)`, userID, input.URL).Scan(&id)
	if !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}
	var count int
	if err := tx.QueryRow(ctx, `select count(*) from reading_items where user_id = $1`, userID).Scan(&count); err != nil {
		return "", err
	}
	if count >= maxReading {
		return "", invalid("there is room for %d things to read; remove some first", maxReading)
	}
	err = tx.QueryRow(ctx, `
		insert into reading_items (user_id, title, url, status, note, finished_at)
		values ($1, $2, coalesce($3, ''), coalesce($4::text, 'to_read'), coalesce($5, ''), case when $4::text = 'done' then now() end)
		returning id::text
	`, userID, input.Title, input.URL, input.Status, input.Note).Scan(&id)
	return id, planningError(err)
}

func (s *ReadingStore) Change(ctx context.Context, userID, id string, input ReadingInput) (ReadingItem, error) {
	if err := input.check(); err != nil {
		return ReadingItem{}, err
	}
	rows, err := s.db.Query(ctx, `
		update reading_items set
		    title = coalesce($3, title), url = coalesce($4, url), status = coalesce($5, status), note = coalesce($6, note),
		    finished_at = case when coalesce($5, status) = 'done' then coalesce(finished_at, now()) end, updated_at = now()
		where user_id = $1 and id = $2
		returning `+readingColumns, userID, id, input.Title, input.URL, input.Status, input.Note)
	if err != nil {
		return ReadingItem{}, planningError(err)
	}
	item, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[ReadingItem])
	if errors.Is(normalizeWriteError(err), ErrConflict) {
		return ReadingItem{}, invalid("that link is already in your list")
	}
	return item, planningError(err)
}

func (s *ReadingStore) Remove(ctx context.Context, userID, id string) error {
	tag, err := s.db.Exec(ctx, `delete from reading_items where user_id = $1 and id = $2`, userID, id)
	if err != nil {
		return planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// Sources is what this person chose, in the order of the list. One that has
// since been taken off the list is left out.
func (s *ReadingStore) Sources(ctx context.Context, userID string) ([]string, error) {
	rows, err := s.db.Query(ctx, `select source from news_choices where user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	chosen, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	kept := map[string]bool{}
	for _, id := range chosen {
		kept[id] = true
	}
	sources := []string{}
	for _, source := range news.Sources {
		if kept[source.ID] {
			sources = append(sources, source.ID)
		}
	}
	return sources, nil
}

func (s *ReadingStore) ChooseSources(ctx context.Context, userID string, sources []string) error {
	for _, id := range sources {
		if news.Find(id) == nil {
			return invalid("that news source is not one of ours")
		}
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `delete from news_choices where user_id = $1 and source <> all($2::text[])`, userID, sources); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `insert into news_choices (user_id, source) select $1, unnest($2::text[]) on conflict do nothing`, userID, sources)
		return err
	})
}
