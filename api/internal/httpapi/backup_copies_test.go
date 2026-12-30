package httpapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
)

type elsewhere struct {
	files map[string]string
	down  bool
	asked int
}

func (n *nights) copiesTo() *elsewhere {
	e := &elsewhere{files: map[string]string{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.asked++
		if e.down {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		body, _ := io.ReadAll(r.Body)
		e.files[filepath.Base(r.URL.Path)] = string(body)
	}))
	n.t.Cleanup(server.Close)
	n.server.config.BackupStorage = backup.Storage{Endpoint: server.URL, Bucket: "copies", KeyID: "id", Secret: "secret"}
	return e
}

func TestEachBackupIsCopiedElsewhereOnce(t *testing.T) {
	n := newNights(t)
	ctx := context.Background()
	n.server.runBackupPass(ctx, lusakaHour("2026-12-29", 3))
	if n.count("copied_at is not null") != 0 {
		t.Fatal("copied with nowhere to copy to")
	}

	away := n.copiesTo()
	away.down = true
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 3))
	if n.count("status = 'completed'") != 2 || n.count("copied_at is not null") != 0 {
		t.Fatal("a copy that failed must not count, nor spoil the backup")
	}
	away.down = false
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 4))
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 5))
	if n.count("copied_at is not null") != 2 || len(away.files) != 2 || away.asked != 4 {
		t.Errorf("%d marked, %d there, asked %d times", n.count("copied_at is not null"), len(away.files), away.asked)
	}
	for name, content := range away.files {
		here, err := os.ReadFile(filepath.Join(n.dir, name))
		if err != nil || string(here) != content {
			t.Errorf("%s is not the same there: %v", name, err)
		}
	}
	jobs, err := n.server.admin.ListBackupJobs(ctx)
	if err != nil || jobs[0].CopiedAt == nil {
		t.Errorf("the console is not told: %v", err)
	}
}

func TestADamagedBackupIsNotCopiedAndDoesNotHoldUpTheOthers(t *testing.T) {
	n := newNights(t)
	ctx := context.Background()
	n.server.runBackupPass(ctx, lusakaHour("2026-12-29", 3))
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 3))
	var name string
	if err := n.db.QueryRow(ctx, `select file_name from backup_jobs where scheduled_for = '2026-12-30'`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(n.dir, name), []byte("damaged"), 0600); err != nil {
		t.Fatal(err)
	}
	away := n.copiesTo()
	n.server.runBackupPass(ctx, lusakaHour("2026-12-30", 4))
	if _, sent := away.files[name]; sent || len(away.files) != 1 {
		t.Errorf("copied %d, the damaged one among them: %v", len(away.files), sent)
	}
}

func TestAdministratorsAreToldWhenCopiesStop(t *testing.T) {
	n := newNights(t)
	ctx := context.Background()
	add := func(at string, copied bool) {
		n.exec(`insert into backup_jobs (requested_by, status, file_name, checksum_sha256, requested_at, completed_at, copied_at)
			values ($1, 'completed', $2::text, 'x', $2::text::timestamptz, $2::text::timestamptz, case when $3 then now() end)`, n.userID, at, copied)
	}
	add("2026-12-27 02:00+02", true)
	add("2026-12-29 20:00+02", false)
	if err := n.server.warnOfMissedCopy(ctx, lusakaHour("2026-12-30", 8)); err != nil || len(n.mail.sent) != 0 {
		t.Fatalf("warned someone who never asked for copies: %v", err)
	}
	n.copiesTo()
	for range 2 {
		if err := n.server.warnOfMissedCopy(ctx, lusakaHour("2026-12-30", 8)); err != nil {
			t.Fatal(err)
		}
	}
	if len(n.mail.sent) != 1 || !strings.Contains(n.mail.sent[0].Text, "27 December 2026 at 02:00") {
		t.Fatalf("warnings: %+v", n.mail.sent)
	}
	// No backups at all has a warning of its own, and one is enough.
	if err := n.server.warnOfMissedCopy(ctx, lusakaHour("2027-01-02", 8)); err != nil || len(n.mail.sent) != 1 {
		t.Errorf("%d warnings, %v", len(n.mail.sent), err)
	}
	add("2027-01-02 07:00+02", true)
	if err := n.server.warnOfMissedCopy(ctx, lusakaHour("2027-01-02", 9)); err != nil || len(n.mail.sent) != 1 {
		t.Errorf("warned although the newest is copied: %v", err)
	}
}
