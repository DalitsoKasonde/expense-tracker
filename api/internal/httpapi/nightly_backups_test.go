package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/mail"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func TestOldBackupsThinOutButNeverRunOut(t *testing.T) {
	last := time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)
	kept := map[string]store.KeptBackup{}
	list := func() (newestFirst []store.KeptBackup) {
		for day := last; day.Year() >= 2025; day = day.AddDate(0, 0, -1) {
			if one, ok := kept[day.Format(time.DateOnly)]; ok {
				newestFirst = append(newestFirst, one)
			}
		}
		return newestFirst
	}
	for day := time.Date(2025, 12, 1, 0, 0, 0, 0, time.UTC); !day.After(last); day = day.AddDate(0, 0, 1) {
		name := day.Format(time.DateOnly)
		kept[name] = store.KeptBackup{ID: name, Night: day}
		for _, old := range backupsToRemove(list()) {
			delete(kept, old.ID)
		}
	}
	var got []string
	for _, one := range list() {
		got = append(got, one.ID)
	}
	want := "2026-12-30 2026-12-29 2026-12-28 2026-12-27 2026-12-26 2026-12-25 2026-12-24 2026-12-20 2026-12-13 2026-11-30 2026-10-31 2026-09-30 2026-08-31 2026-07-31"
	if strings.Join(got, " ") != want {
		t.Errorf("kept %s\nwant %s", strings.Join(got, " "), want)
	}
	// Nothing is removed for being old when nothing newer has replaced it.
	if gone := backupsToRemove(list()); len(gone) != 0 {
		t.Errorf("removed %v without a newer one", gone)
	}
}

func TestABackupLeavesRoomForEverythingElse(t *testing.T) {
	const gigabyte = 1 << 30
	for _, test := range []struct {
		free, database int64
		want           bool
	}{{3 * gigabyte, gigabyte, true}, {3*gigabyte - 1, gigabyte, false}, {gigabyte / 2, 1, false}, {0, 0, false}} {
		if got := roomForBackup(test.free, test.database); got != test.want {
			t.Errorf("%d free for %d: %v", test.free, test.database, got)
		}
	}
	if free, err := backup.FreeSpace(t.TempDir()); err != nil || free <= 0 {
		t.Errorf("free space = %d, %v", free, err)
	}
}

type outbox struct{ sent []mail.Message }

func (o *outbox) Send(_ context.Context, message mail.Message) error {
	o.sent = append(o.sent, message)
	return nil
}
func (o *outbox) Configured() bool { return true }

type nights struct {
	*ledger
	server *Server
	mail   *outbox
	dir    string
}

// newNights starts with no backups at all, and one administrator to warn.
func newNights(t *testing.T) *nights {
	l := newLedger(t)
	if _, err := exec.LookPath("pg_dump"); err != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("pg_dump must be available in CI: this test may not be skipped there")
		}
		t.Skip("pg_dump is not installed")
	}
	n := &nights{ledger: l, mail: &outbox{}, dir: t.TempDir()}
	n.server = NewServer(config.Config{
		DatabaseURL: os.Getenv("TEST_DATABASE_URL"), BackupDir: n.dir, AppPublicURL: "https://app.example.test",
		BackupEncryptionKey: base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)),
	}, l.db)
	n.server.mailer.sender = n.mail
	n.exec(`delete from backup_jobs`)
	n.exec(`insert into users (email, password_hash, display_name, role) values ($1, 'x', 'Admin', 'system_admin')`, fmt.Sprintf("admin-%d@example.test", time.Now().UnixNano()))
	t.Cleanup(func() {
		for _, query := range []string{`delete from backup_jobs`, `delete from users where role = 'system_admin' and password_hash = 'x'`} {
			_, _ = l.db.Exec(context.Background(), query)
		}
	})
	return n
}

func (n *nights) exec(query string, args ...any) {
	n.t.Helper()
	if _, err := n.db.Exec(context.Background(), query, args...); err != nil {
		n.t.Fatal(err)
	}
}

func (n *nights) count(where string) (count int) {
	n.t.Helper()
	if err := n.db.QueryRow(context.Background(), `select count(*) from backup_jobs where `+where).Scan(&count); err != nil {
		n.t.Fatal(err)
	}
	return count
}

func (n *nights) files() int {
	entries, err := os.ReadDir(n.dir)
	if err != nil {
		n.t.Fatal(err)
	}
	return len(entries)
}

func lusakaHour(day string, hour int) time.Time {
	parsed, _ := time.ParseInLocation(time.DateOnly, day, lusakaLocation)
	return parsed.Add(time.Duration(hour) * time.Hour)
}

func TestOneBackupIsMadeEachNight(t *testing.T) {
	n := newNights(t)
	ctx := context.Background()
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 1))
	if n.count("true") != 0 {
		t.Error("made one before the hour")
	}
	for _, hour := range []int{2, 3, 15} {
		n.server.runBackupPass(ctx, lusakaHour("2026-12-30", hour))
	}
	if n.count("status = 'completed' and scheduled_for = '2026-12-30' and requested_by is null") != 1 || n.count("true") != 1 || n.files() != 1 {
		t.Fatalf("%d backups and %d files, want one of each", n.count("true"), n.files())
	}
	n.server.runBackupPass(ctx, lusakaHour("2026-12-31", 9))
	if n.count("status = 'completed'") != 2 || len(n.mail.sent) != 0 {
		t.Errorf("a server that was down at two: %d backups, %d warnings", n.count("status = 'completed'"), len(n.mail.sent))
	}
	jobs, err := n.server.admin.ListBackupJobs(ctx)
	if err != nil || len(jobs) != 2 || jobs[0].ScheduledFor == nil || *jobs[0].ScheduledFor != "2026-12-31" || jobs[0].RequestedBy != nil {
		t.Errorf("list: %+v %v", jobs, err)
	}
}

func TestOldFilesAreDeletedButNeverOnesMadeByHand(t *testing.T) {
	n := newNights(t)
	write := func(name string) {
		if err := os.WriteFile(filepath.Join(n.dir, name), []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for day := 1; day <= 20; day++ {
		name := fmt.Sprintf("night-%02d", day)
		if day != 10 { // One whose file is already gone.
			write(name)
		}
		n.exec(`insert into backup_jobs (scheduled_for, status, file_name, completed_at) values (make_date(2026, 12, $1), 'completed', $2, now())`, day, name)
	}
	write("by-hand")
	n.exec(`insert into backup_jobs (requested_by, status, file_name, requested_at, completed_at) values ($1, 'completed', 'by-hand', '2020-01-01', '2020-01-01')`, n.userID)

	n.server.runBackupPass(context.Background(), lusakaHour("2026-12-21", 2))
	// Seven nights from the 15th, the Sundays before them, and nothing older.
	left := n.count("scheduled_for is not null and removed_at is null")
	if left != 9 || n.files() != left+1 {
		t.Errorf("%d nightly backups and %d files left", left, n.files())
	}
	if _, err := os.Stat(filepath.Join(n.dir, "by-hand")); err != nil {
		t.Errorf("the one made by hand: %v", err)
	}
	if n.count("requested_by is not null and removed_at is null") != 1 {
		t.Error("the one made by hand is marked as removed")
	}
}

func TestAFailingBackupIsTriedThreeTimesAndThenReported(t *testing.T) {
	n := newNights(t)
	ctx := context.Background()
	n.exec(`insert into backup_jobs (requested_by, status, file_name, requested_at, completed_at) values ($1, 'completed', 'old', '2026-12-28 10:00+02', '2026-12-28 10:00+02')`, n.userID)
	n.server.config.DatabaseURL = "postgres://nobody@127.0.0.1:1/none?sslmode=disable"
	for hour := 2; hour < 12; hour++ {
		n.server.runBackupPass(ctx, lusakaHour("2026-12-30", hour))
	}
	if n.count("status = 'failed'") != 3 || n.files() != 0 {
		t.Errorf("%d failures and %d files", n.count("status = 'failed'"), n.files())
	}
	if len(n.mail.sent) != 1 || !strings.Contains(n.mail.sent[0].Text, "28 December 2026 at 10:00") || strings.Contains(n.mail.sent[0].Text, "127.0.0.1") {
		t.Fatalf("warnings: %+v", n.mail.sent)
	}
	n.server.runBackupPass(ctx, lusakaHour("2026-12-31", 8))
	if len(n.mail.sent) != 2 {
		t.Errorf("%d warnings after a second day", len(n.mail.sent))
	}
}

func TestABackupCutShortIsClosedAndItsExportDeleted(t *testing.T) {
	n := newNights(t)
	n.exec(`insert into backup_jobs (scheduled_for, status, requested_at, started_at) values ('2026-12-30', 'running', now() - interval '3 hours', now() - interval '3 hours')`)
	n.exec(`insert into backup_jobs (requested_by, status) values ($1, 'running')`, n.userID)
	for name, age := range map[string]time.Duration{".database-old.dump": 3 * time.Hour, ".database-new.dump": time.Minute} {
		path := filepath.Join(n.dir, name)
		if err := os.WriteFile(path, []byte("everything"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, time.Now().Add(-age), time.Now().Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	n.server.runBackupPass(context.Background(), lusakaHour("2026-12-30", 6))
	if n.count("status = 'failed'") != 1 || n.count("status = 'completed' and scheduled_for = '2026-12-30'") != 1 || n.count("status = 'running'") != 1 {
		t.Error("the one cut short was not closed and made again, or one still going was")
	}
	if leftovers, _ := filepath.Glob(filepath.Join(n.dir, unencryptedPattern)); len(leftovers) != 1 || !strings.HasSuffix(leftovers[0], "new.dump") {
		t.Errorf("exports left: %v", leftovers)
	}
}
