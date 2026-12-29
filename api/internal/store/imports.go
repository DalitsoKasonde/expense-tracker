package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Import struct {
	ID       string      `json:"id"`
	UserID   string      `json:"userId"`
	FileName string      `json:"fileName"`
	Status   string      `json:"status"` // uploaded, parsed, needs_mapping, ready_to_confirm, confirmed, failed, undone
	Error    *string     `json:"error"`
	Rows     []ImportRow `json:"rows,omitempty"`
	// RowCount is what the workbook held and RecordedCount what was saved from it,
	// including entries deleted since. They differ only for imports confirmed
	// before a failed row stopped the whole import.
	RowCount      int    `json:"rowCount"`
	RecordedCount int    `json:"recordedCount"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type ImportRow struct {
	ID        string           `json:"id"`
	ImportID  string           `json:"importId"`
	RawData   json.RawMessage  `json:"rawData"`
	Mapped    *json.RawMessage `json:"mapped"`
	Error     *string          `json:"error"`
	CreatedAt string           `json:"createdAt"`
}

type ImportStore struct {
	db *pgxpool.Pool
}

func NewImportStore(db *pgxpool.Pool) *ImportStore {
	return &ImportStore{db: db}
}

func (s *ImportStore) Create(ctx context.Context, userID, fileName string) (Import, error) {
	var imp Import
	err := s.db.QueryRow(ctx, `
		insert into imports (user_id, file_name, storage_path, status)
		values ($1, $2, '', 'uploaded')
		returning id, user_id, file_name, status, created_at::text, updated_at::text
	`, userID, fileName).Scan(
		&imp.ID, &imp.UserID, &imp.FileName, &imp.Status, &imp.CreatedAt, &imp.UpdatedAt,
	)
	return imp, err
}

func (s *ImportStore) GetByID(ctx context.Context, id, userID string) (Import, error) {
	var imp Import
	err := s.db.QueryRow(ctx, `
		select i.id, i.user_id, i.file_name, i.status, i.error_message, i.created_at::text, i.updated_at::text,
		       (select count(*) from import_rows r where r.import_id = i.id),
		       coalesce(t.recorded, 0)
		from imports i
		left join (
			select import_id, count(*) as recorded
			from transactions
			where user_id = $2 and import_id is not null
			group by import_id
		) t on t.import_id = i.id
		where i.id = $1 and i.user_id = $2
	`, id, userID).Scan(
		&imp.ID, &imp.UserID, &imp.FileName, &imp.Status, &imp.Error, &imp.CreatedAt, &imp.UpdatedAt,
		&imp.RowCount, &imp.RecordedCount,
	)
	if imp.Error != nil && *imp.Error == "" {
		imp.Error = nil
	}
	return imp, err
}

func (s *ImportStore) UpdateStatus(ctx context.Context, id, userID, status string, errMsg *string) error {
	message := ""
	if errMsg != nil {
		message = *errMsg
	}
	_, err := s.db.Exec(ctx, `
		update imports
		set status = $1, error_message = $2, updated_at = now()
		where id = $3 and user_id = $4
	`, status, message, id, userID)
	return err
}

func (s *ImportStore) ListByUser(ctx context.Context, userID string) ([]Import, error) {
	rows, err := s.db.Query(ctx, `
		select i.id, i.user_id, i.file_name, i.status, i.error_message, i.created_at::text, i.updated_at::text,
		       (select count(*) from import_rows r where r.import_id = i.id),
		       coalesce(t.recorded, 0)
		from imports i
		left join (
			select import_id, count(*) as recorded
			from transactions
			where user_id = $1 and import_id is not null
			group by import_id
		) t on t.import_id = i.id
		where i.user_id = $1
		order by i.created_at desc
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var imports []Import
	for rows.Next() {
		var imp Import
		if err := rows.Scan(
			&imp.ID, &imp.UserID, &imp.FileName, &imp.Status, &imp.Error, &imp.CreatedAt, &imp.UpdatedAt,
			&imp.RowCount, &imp.RecordedCount,
		); err != nil {
			return nil, err
		}
		if imp.Error != nil && *imp.Error == "" {
			imp.Error = nil
		}
		imports = append(imports, imp)
	}

	return imports, rows.Err()
}

func (s *ImportStore) CreateRow(ctx context.Context, importID, sheetName string, rowNumber int, rawData json.RawMessage) (ImportRow, error) {
	var row ImportRow
	err := s.db.QueryRow(ctx, `
		insert into import_rows (import_id, sheet_name, row_number, raw_values, normalized_values, status, error_message)
		values ($1, $2, $3, $4, '{}'::jsonb, 'uploaded', '')
		returning id, import_id, raw_values, normalized_values, error_message, created_at::text
	`, importID, sheetName, rowNumber, rawData).Scan(
		&row.ID, &row.ImportID, &row.RawData, &row.Mapped, &row.Error, &row.CreatedAt,
	)
	if row.Error != nil && *row.Error == "" {
		row.Error = nil
	}
	return row, err
}

func (s *ImportStore) GetRows(ctx context.Context, importID string) ([]ImportRow, error) {
	rows, err := s.db.Query(ctx, `
		select id, import_id, raw_values, normalized_values, error_message, created_at::text
		from import_rows
		where import_id = $1
		order by created_at asc, id asc
	`, importID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var importRows []ImportRow
	for rows.Next() {
		var row ImportRow
		if err := rows.Scan(
			&row.ID, &row.ImportID, &row.RawData, &row.Mapped, &row.Error, &row.CreatedAt,
		); err != nil {
			return nil, err
		}
		if row.Error != nil && *row.Error == "" {
			row.Error = nil
		}
		importRows = append(importRows, row)
	}

	return importRows, rows.Err()
}

func (s *ImportStore) UpdateRowMapped(ctx context.Context, rowID string, mapped json.RawMessage, errMsg *string) error {
	status := "mapped"
	errorMessage := ""
	if errMsg != nil {
		status = "error"
		errorMessage = *errMsg
	}
	_, err := s.db.Exec(ctx, `
		update import_rows
		set normalized_values = $1, status = $2, error_message = $3, updated_at = now()
		where id = $4
	`, mapped, status, errorMessage, rowID)
	return err
}

// ImportEntry is the transaction one workbook row becomes.
type ImportEntry struct {
	TransactionDate  string  `json:"transactionDate"`
	EntryKind        string  `json:"entryKind"`
	Amount           int64   `json:"amount"`
	Currency         string  `json:"currency"`
	AccountID        string  `json:"accountId"`
	CategoryName     *string `json:"categoryName,omitempty"`
	IncomeSourceName *string `json:"incomeSourceName,omitempty"`
	Note             *string `json:"note,omitempty"`
}

// Confirm records every row of an import, or none of them. A row that was
// skipped would leave totals quietly short of the workbook they came from.
//
// The import stays locked throughout, so confirming twice records it once: the
// second call waits, finds it confirmed and returns it. That is also what a
// repeat gets when the first answer was lost on the way back.
func (s *ImportStore) Confirm(ctx context.Context, id, userID string, incomeSourceType func(name string) string) (Import, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return Import{}, err
	}
	defer tx.Rollback(ctx)

	// One import at a time for each person: two creating the same categories in
	// different orders would otherwise wait on each other.
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended($1, 0))`, "import:"+userID); err != nil {
		return Import{}, err
	}
	status, err := lockImport(ctx, tx, id, userID)
	if err != nil {
		return Import{}, err
	}
	if status == "confirmed" {
		// Let go of this connection before asking the pool for another.
		_ = tx.Rollback(ctx)
		return s.GetByID(ctx, id, userID)
	}
	if status != "ready_to_confirm" {
		return Import{}, invalid("This import cannot be confirmed. Upload the workbook again.")
	}

	entries, err := importEntries(ctx, tx, id)
	if err != nil {
		return Import{}, err
	}
	if err := checkImportCategories(ctx, tx, userID, entries); err != nil {
		return Import{}, err
	}
	labels := importLabels{tx: tx, userID: userID, categories: map[string]string{}, incomeSources: map[string]string{}}
	checked := map[string]bool{}
	for index, entry := range entries {
		if account := entry.AccountID + " " + entry.Currency; !checked[account] {
			if err := checkImportAccount(ctx, tx, userID, entry.AccountID, entry.Currency); err != nil {
				return Import{}, err
			}
			checked[account] = true
		}
		record := Transaction{
			UserID:          userID,
			TransactionDate: entry.TransactionDate,
			EntryKind:       entry.EntryKind,
			Amount:          entry.Amount,
			Currency:        entry.Currency,
			AccountID:       entry.AccountID,
			Note:            entry.Note,
			Source:          "import",
			ImportID:        &id,
		}
		if name := trimmed(entry.CategoryName); name != "" {
			categoryID, err := labels.category(ctx, name)
			if err != nil {
				return Import{}, err
			}
			record.CategoryID = &categoryID
		}
		if name := trimmed(entry.IncomeSourceName); name != "" {
			sourceID, err := labels.incomeSource(ctx, name, incomeSourceType(name))
			if err != nil {
				return Import{}, err
			}
			record.IncomeSourceID = &sourceID
		}
		if _, err := createTransaction(ctx, tx, record); err != nil {
			if IsInvalidReference(err) {
				return Import{}, invalid("Nothing was imported: row %d could not be saved. Upload the workbook again.", index+1)
			}
			return Import{}, err
		}
	}

	return s.finish(ctx, tx, id, userID, "confirmed")
}

// Undo removes everything an import recorded.
func (s *ImportStore) Undo(ctx context.Context, id, userID string) (Import, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return Import{}, err
	}
	defer tx.Rollback(ctx)

	status, err := lockImport(ctx, tx, id, userID)
	if err != nil {
		return Import{}, err
	}
	if status == "undone" {
		// Let go of this connection before asking the pool for another.
		_ = tx.Rollback(ctx)
		return s.GetByID(ctx, id, userID)
	}
	if status != "confirmed" {
		return Import{}, invalid("Only a confirmed import can be undone.")
	}
	if err := lockOpenImportAccounts(ctx, tx, id, userID); err != nil {
		return Import{}, err
	}
	if _, err := tx.Exec(ctx, `
		update transactions
		set deleted_at = now(), updated_at = now()
		where user_id = $1 and import_id = $2 and deleted_at is null
	`, userID, id); err != nil {
		return Import{}, err
	}
	return s.finish(ctx, tx, id, userID, "undone")
}

// lockOpenImportAccounts refuses to undo an import that reaches a closed account.
// An account is closed at zero, and taking entries out from under it would give
// it a balance again, on an account no screen shows. Locked in id order, as
// deleting an entry does, so the two never wait on each other.
func lockOpenImportAccounts(ctx context.Context, tx pgx.Tx, importID, userID string) error {
	rows, err := tx.Query(ctx, `
		select name, archived_at is not null
		from accounts
		where user_id = $1 and id in (
			select unnest(array[account_id, destination_account_id])
			from transactions
			where user_id = $1 and import_id = $2 and deleted_at is null
		)
		order by id
		for update
	`, userID, importID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var closed bool
		if err := rows.Scan(&name, &closed); err != nil {
			return err
		}
		if closed {
			return invalid("This import cannot be undone: some of its entries are in %s, which you have closed.", name)
		}
	}
	return rows.Err()
}

func (s *ImportStore) finish(ctx context.Context, tx pgx.Tx, id, userID, status string) (Import, error) {
	if _, err := tx.Exec(ctx, `
		update imports set status = $1, error_message = '', updated_at = now() where id = $2 and user_id = $3
	`, status, id, userID); err != nil {
		return Import{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Import{}, err
	}
	return s.GetByID(ctx, id, userID)
}

func lockImport(ctx context.Context, tx pgx.Tx, id, userID string) (string, error) {
	var status string
	err := tx.QueryRow(ctx, `
		select status from imports where id = $1 and user_id = $2 for update
	`, id, userID).Scan(&status)
	if IsInvalidReference(err) {
		return "", ErrNotFound
	}
	return status, normalizeWriteError(err)
}

func importEntries(ctx context.Context, tx pgx.Tx, importID string) ([]ImportEntry, error) {
	rows, err := tx.Query(ctx, `
		select coalesce(raw_values->>'label', ''), normalized_values
		from import_rows
		where import_id = $1
		order by created_at asc, id asc
	`, importID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var entries []ImportEntry
	for rows.Next() {
		var label string
		var mapped []byte
		if err := rows.Scan(&label, &mapped); err != nil {
			return nil, err
		}
		var entry ImportEntry
		if err := json.Unmarshal(mapped, &entry); err != nil || !importable(entry) {
			return nil, invalid("Nothing was imported: row %d (%s) could not be read. Upload the workbook again.", len(entries)+1, label)
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, invalid("This import has no rows. Upload the workbook again.")
	}
	return entries, nil
}

func importable(entry ImportEntry) bool {
	switch entry.EntryKind {
	case "income_earned", "expense_living", "saving_transfer":
		return entry.Amount > 0 && entry.TransactionDate != "" && entry.AccountID != "" && entry.Currency != ""
	}
	return false
}

// checkImportAccount looks again at the account chosen when the workbook was
// uploaded, which may have been days ago. The lock keeps it as it is until the
// rows are saved: entries in another currency would count towards no balance.
func checkImportAccount(ctx context.Context, tx pgx.Tx, userID, accountID, currency string) error {
	var name, accountCurrency string
	var closed bool
	err := tx.QueryRow(ctx, `
		select name, currency, archived_at is not null from accounts where id = $1 and user_id = $2 for share
	`, accountID, userID).Scan(&name, &accountCurrency, &closed)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && closed) {
		return invalid("Nothing was imported: the account you chose has been closed. Upload the workbook again and choose another.")
	}
	if err != nil {
		return err
	}
	if accountCurrency != currency {
		return invalid("Nothing was imported: %s is now in %s but this import is in %s. Upload the workbook again.", name, accountCurrency, currency)
	}
	return nil
}

// checkImportCategories names every category in the way at once, so the person
// can rename them all before confirming again. Names are unique across groups: an
// income category called "Church" stops an expense one from being created.
func checkImportCategories(ctx context.Context, tx pgx.Tx, userID string, entries []ImportEntry) error {
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if name := trimmed(entry.CategoryName); name != "" {
			names = append(names, name)
		}
	}
	rows, err := tx.Query(ctx, `
		select c.name from categories c
		where c.user_id = $1 and c.name = any($2::text[]) and c.category_group <> 'expense'
		  and not exists (
			select 1 from categories e
			where e.user_id = $1 and e.category_group = 'expense' and lower(btrim(e.name)) = lower(c.name)
		  )
		order by c.name
	`, userID, names)
	if err != nil {
		return err
	}
	clashes, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	switch len(clashes) {
	case 0:
		return nil
	case 1:
		return invalid("Nothing was imported: the workbook has expenses called %q, but your category with that name is not an expense category. Rename it in Settings, then confirm again.", clashes[0])
	}
	return invalid("Nothing was imported: the workbook has expenses called \"%s\", but your categories with those names are not expense categories. Rename them in Settings, then confirm again.", strings.Join(clashes, "\", \""))
}

// importLabels finds the categories and income sources an import names, creating
// the missing ones in the same transaction so a failed import leaves none behind.
type importLabels struct {
	tx                        pgx.Tx
	userID                    string
	categories, incomeSources map[string]string
}

func (l importLabels) category(ctx context.Context, name string) (string, error) {
	key := strings.ToLower(name)
	if id, ok := l.categories[key]; ok {
		return id, nil
	}
	// Clashes were ruled out before the first row; this catches one made since.
	var id, group string
	find := func() error {
		return l.tx.QueryRow(ctx, `
			select id, category_group from categories
			where user_id = $1 and (name = $2 or (lower(btrim(name)) = lower($2) and category_group = 'expense'))
			order by category_group = 'expense' desc, created_at, id
			limit 1
		`, l.userID, name).Scan(&id, &group)
	}
	err := find()
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := l.tx.Exec(ctx, `
			insert into categories (user_id, name, category_group) values ($1, $2, 'expense')
			on conflict (user_id, name) do nothing
		`, l.userID, name); err != nil {
			return "", err
		}
		err = find()
	}
	if err != nil {
		return "", err
	}
	if group != "expense" {
		return "", invalid("Nothing was imported: the workbook has expenses called %q, but your category with that name is not an expense category. Rename it in Settings, then confirm again.", name)
	}
	l.categories[key] = id
	return id, nil
}

func (l importLabels) incomeSource(ctx context.Context, name, sourceType string) (string, error) {
	key := strings.ToLower(name)
	if id, ok := l.incomeSources[key]; ok {
		return id, nil
	}
	var id string
	err := l.tx.QueryRow(ctx, `
		select id from income_sources
		where user_id = $1 and lower(btrim(name)) = lower($2)
		order by created_at, id
		limit 1
	`, l.userID, name).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		// The no-op update returns the row if another request added it meanwhile.
		err = l.tx.QueryRow(ctx, `
			insert into income_sources (user_id, name, source_type) values ($1, $2, $3)
			on conflict (user_id, name) do update set name = excluded.name
			returning id
		`, l.userID, name, sourceType).Scan(&id)
	}
	if err != nil {
		return "", err
	}
	l.incomeSources[key] = id
	return id, nil
}

func trimmed(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}
