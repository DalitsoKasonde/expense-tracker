package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/database"
	"github.com/dalitsokasonde/expense-tracker/api/internal/migrations"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// contents fingerprints every table, so a restored database can be compared with
// the one it came from down to the last value.
func contents(t *testing.T, db *pgxpool.Pool) map[string]string {
	t.Helper()
	ctx := context.Background()
	rows, err := db.Query(ctx, `select tablename from pg_tables where schemaname = 'public'`)
	if err != nil {
		t.Fatal(err)
	}
	tables, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]string{}
	for _, table := range tables {
		var count int
		var fingerprint string
		if err := db.QueryRow(ctx, `
			select count(*), coalesce(md5(string_agg(line, '|' order by line)), '')
			from (select md5(r::text) as line from `+pgx.Identifier{table}.Sanitize()+` r) lines
		`).Scan(&count, &fingerprint); err != nil {
			t.Fatal(err)
		}
		found[table] = fmt.Sprintf("%d rows %s", count, fingerprint)
	}
	return found
}

// Runs what the admin console runs, then follows the restore steps in
// deploy/README.md into an empty database.
func TestABackupRestoresToTheSameDatabase(t *testing.T) {
	l := newLedger(t)
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, err := exec.LookPath(tool); err != nil {
			if os.Getenv("CI") != "" {
				t.Fatalf("%s must be available in CI: this test may not be skipped there", tool)
			}
			t.Skipf("%s is not installed", tool)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	wallet, savings := l.account("Airtel", "cash", 50_000), l.account("Savings", "bank", 0)
	l.id(l.send("POST", "/v1/transactions", "", spending(wallet, 1_250, 25)), http.StatusCreated)
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": "2026-03-01", "entryKind": "saving_transfer", "amount": 10_000, "currency": "ZMW",
		"accountId": wallet, "destinationAccountId": savings, "note": "Ndalama “za” sukulu — 50%\n\\ 🎒",
	}), http.StatusCreated)
	l.loan("Lender", "ZMW", wallet, 7_000)

	databaseURL, key, directory := os.Getenv("TEST_DATABASE_URL"), base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)), t.TempDir()
	server := &Server{db: l.db, admin: store.NewAdminStore(l.db), config: config.Config{
		DatabaseURL: databaseURL, BackupDir: directory, BackupEncryptionKey: key,
	}}
	job, err := server.admin.CreateBackupJob(ctx, l.userID)
	if err != nil {
		t.Fatal(err)
	}
	before := contents(t, l.db)
	server.executeBackup(job.ID)
	var status, file string
	if err := l.db.QueryRow(ctx, `select status, coalesce(file_name, '') from backup_jobs where id = $1`, job.ID).Scan(&status, &file); err != nil {
		t.Fatal(err)
	}
	if status != "completed" {
		t.Fatalf("the backup %s; the log above says why", status)
	}
	if files, _ := os.ReadDir(directory); len(files) != 1 {
		t.Errorf("%d files left in the backup folder, want only the encrypted one", len(files))
	}

	opened := filepath.Join(directory, "opened.dump")
	if err := backup.Decrypt(filepath.Join(directory, file), opened, key); err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("restore_test_%d", time.Now().UnixNano())
	if _, err := l.db.Exec(ctx, `create database `+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = l.db.Exec(context.Background(), `drop database if exists `+name+` with (force)`) })
	target, err := url.Parse(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	target.Path = "/" + name
	if output, err := exec.CommandContext(ctx, "pg_restore", "--no-owner", "--no-acl", "--exit-on-error", "--single-transaction", "--dbname", target.String(), opened).CombinedOutput(); err != nil {
		t.Fatalf("pg_restore: %v: %s", err, output)
	}

	restored, err := database.Open(ctx, target.String())
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	after := contents(t, restored)
	if len(before) < 20 || len(after) != len(before) {
		t.Errorf("%d tables came back out of %d", len(after), len(before))
	}
	for table, want := range before {
		// Its own row went from waiting to running before it was copied.
		if table != "backup_jobs" && after[table] != want {
			t.Errorf("%s: %s, want %s", table, after[table], want)
		}
	}

	// The app has to start on it, as it does after any deployment, and agree.
	if err := migrations.RunWithOptions(ctx, restored, "up", "../../migrations", migrations.Options{SkipDevelopmentSeeds: true}); err != nil {
		t.Fatal(err)
	}
	copied := &ledger{t: t, db: restored, handler: New(config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}, restored), token: l.token, userID: l.userID}
	worth := func(from *ledger) (figure struct {
		NetWorth int64 `json:"netWorth"`
	}) {
		if err := json.Unmarshal(from.send("GET", "/v1/dashboard/unified?currency=ZMW", "", nil).Body.Bytes(), &figure); err != nil {
			t.Fatal(err)
		}
		return figure
	}
	if got, want := worth(copied), worth(l); got != want || want.NetWorth != 48_725 {
		t.Errorf("net worth is %d after restoring and was %d, want 48725", got.NetWorth, want.NetWorth)
	}
	copied.wantBalance(savings, 10_000)
	copied.id(copied.send("POST", "/v1/transactions", "", spending(wallet, 100, 0)), http.StatusCreated)
}
