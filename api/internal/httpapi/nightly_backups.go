package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/mail"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

const (
	// backupHour, in Lusaka, is when the fewest people would notice the server
	// being busy. A server that was down then makes the backup when it is back.
	backupHour     = 2
	backupTick     = 15 * time.Minute
	backupAttempts = 3
	// backupLate leaves room for one that ran late, but not for a missed night.
	backupLate = 36 * time.Hour

	keepNights, keepWeeks, keepMonths = 7, 4, 6

	// spareDisk is left for the database and the other apps on the server: a full
	// disk stops all of them.
	spareDisk = 1 << 30

	unencryptedPattern = ".database-*.dump"
)

// roomForBackup allows for the export and its encrypted copy, which are both
// there for a moment. Each is about the size of the database at most.
func roomForBackup(freeBytes, databaseBytes int64) bool {
	return freeBytes-2*databaseBytes >= spareDisk
}

// StartBackupScheduler makes a backup every night, in this process for the same
// reason as the digests.
func (s *Server) StartBackupScheduler(ctx context.Context) {
	if strings.TrimSpace(s.config.BackupDir) == "" || strings.TrimSpace(s.config.BackupEncryptionKey) == "" {
		log.Print("backup: BACKUP_DIR or BACKUP_ENCRYPTION_KEY is not set, nightly backups are off")
		return
	}
	go func() {
		ticker := time.NewTicker(backupTick)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runBackupPass(ctx, time.Now())
			}
		}
	}()
	log.Printf("backup: nightly backups are on, after %02d:00 in Lusaka", backupHour)
}

func (s *Server) runBackupPass(ctx context.Context, now time.Time) {
	local := now.In(lusakaLocation)
	// Twice as long as one may take, because it may have waited for another.
	if err := s.admin.FailAbandonedBackups(ctx, 2*backupTimeout); err != nil {
		log.Printf("backup: could not close abandoned backups: %v", err)
	}
	removeUnencryptedLeftovers(s.config.BackupDir, 2*backupTimeout)

	if local.Hour() >= backupHour {
		id, err := s.admin.ClaimNightlyBackup(ctx, local.Format(time.DateOnly), backupAttempts)
		if err != nil {
			log.Printf("backup: could not queue tonight's: %v", err)
		} else if id != "" {
			s.executeBackup(id)
			s.removeOldBackups(ctx)
		}
	}
	if local.Hour() >= digestSendHour {
		if err := s.warnOfMissedBackup(ctx, now); err != nil {
			log.Printf("backup: could not warn that one was missed: %v", err)
		}
	}
}

// removeUnencryptedLeftovers deletes exports that a restart left behind, which
// hold everything in the database for anyone who can read the disk.
func removeUnencryptedLeftovers(directory string, olderThan time.Duration) {
	paths, _ := filepath.Glob(filepath.Join(directory, unencryptedPattern))
	for _, path := range paths {
		if info, err := os.Stat(path); err == nil && time.Since(info.ModTime()) > olderThan {
			if err := os.Remove(path); err != nil {
				log.Printf("backup: could not delete an unfinished export: %v", err)
			}
		}
	}
}

func (s *Server) removeOldBackups(ctx context.Context) {
	kept, err := s.admin.NightlyBackupsKept(ctx)
	if err != nil {
		log.Printf("backup: could not list old backups: %v", err)
		return
	}
	for _, old := range backupsToRemove(kept) {
		err := os.Remove(filepath.Join(s.config.BackupDir, filepath.Base(old.FileName)))
		if err == nil || errors.Is(err, os.ErrNotExist) {
			err = s.admin.MarkBackupRemoved(ctx, old.ID)
		}
		if err != nil {
			log.Printf("backup: could not remove %s: %v", old.FileName, err)
		}
	}
}

// backupsToRemove picks, newest first, those that are not the latest of one of the
// last nights, weeks or months that have one. Counting backups and not days means
// that when they stop being made, the ones there are stay.
func backupsToRemove(newestFirst []store.KeptBackup) []store.KeptBackup {
	nights, weeks, months := map[string]bool{}, map[string]bool{}, map[string]bool{}
	first := func(seen map[string]bool, period string, most int) bool {
		if seen[period] || len(seen) >= most {
			return false
		}
		seen[period] = true
		return true
	}
	var remove []store.KeptBackup
	for _, one := range newestFirst {
		year, week := one.Night.ISOWeek()
		night := first(nights, one.Night.Format(time.DateOnly), keepNights)
		weekly := first(weeks, fmt.Sprintf("%d-%d", year, week), keepWeeks)
		monthly := first(months, one.Night.Format("2006-01"), keepMonths)
		if !night && !weekly && !monthly {
			remove = append(remove, one)
		}
	}
	return remove
}

func (s *Server) warnOfMissedBackup(ctx context.Context, now time.Time) error {
	last, finished, err := s.admin.LastBackup(ctx)
	if err != nil || last == nil || now.Sub(*last) < backupLate {
		return err
	}
	admins, err := s.admin.ActiveSystemAdmins(ctx)
	if err != nil {
		return err
	}
	since := "No backup has ever finished."
	if finished {
		since = "The last backup that finished was on " + last.In(lusakaLocation).Format("2 January 2006 at 15:04") + "."
	}
	subject := "Expenses has not been backed up"
	var problems []error
	for _, admin := range admins {
		err := s.mailer.send(ctx, outgoing{
			UserID:    &admin.ID,
			Recipient: admin.Email,
			Kind:      store.EmailKindAdminAlert,
			Subject:   subject,
			DedupeKey: fmt.Sprintf("backup-missed:%s:%s", admin.ID, now.In(lusakaLocation).Format(time.DateOnly)),
			Document: mail.Document{
				Preheader: since,
				Heading:   subject,
				Blocks: []mail.Block{
					mail.Paragraph(greeting(admin.DisplayName)),
					mail.Paragraph(since + " Anything entered since then exists only on the server."),
					mail.Paragraph("Open Backups to see what went wrong and to make one now."),
					mail.Button{Label: "Open Backups", URL: s.mailer.link("/admin/backups")},
				},
			},
		})
		if err != nil && !errors.Is(err, store.ErrEmailAlreadySent) {
			problems = append(problems, err)
		}
	}
	return errors.Join(problems...)
}
