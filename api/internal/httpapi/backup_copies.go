package httpapi

import (
	"context"
	"log"
	"path/filepath"
	"time"
)

// copyBackups sends every finished backup that has no copy yet to storage away
// from this server, which would otherwise take its backups with it when it goes.
// One that fails is tried again on the next pass.
func (s *Server) copyBackups(ctx context.Context) {
	// The mistake in half-made settings was logged when the server started.
	if on, err := s.config.BackupStorage.Configured(); err != nil || !on {
		return
	}
	waiting, err := s.admin.UncopiedBackups(ctx)
	if err != nil {
		log.Printf("backup: could not list those without a copy: %v", err)
		return
	}
	failures := 0
	for _, one := range waiting {
		if err := s.copyBackup(ctx, one.ID, one.FileName, one.Checksum); err != nil {
			log.Printf("backup: could not copy %s: %v", one.FileName, err)
			// One bad file must not hold up the others, but when the storage is
			// the trouble there is no use in trying every one of them.
			if failures++; failures == 2 {
				return
			}
		}
	}
}

func (s *Server) copyBackup(ctx context.Context, id, fileName, checksum string) error {
	ctx, cancel := context.WithTimeout(ctx, backupTimeout)
	defer cancel()
	if err := s.config.BackupStorage.Copy(ctx, filepath.Join(s.config.BackupDir, filepath.Base(fileName)), checksum); err != nil {
		return err
	}
	return s.admin.MarkBackupCopied(ctx, id)
}

func (s *Server) warnOfMissedCopy(ctx context.Context, now time.Time) error {
	if on, err := s.config.BackupStorage.Configured(); err == nil && !on {
		return nil
	}
	// When no backup is being made at all, that is the warning to send.
	if made, _, err := s.admin.LastBackup(ctx); err != nil || made == nil || now.Sub(*made) >= backupLate {
		return err
	}
	last, copied, err := s.admin.LastCopiedBackup(ctx)
	if err != nil || last == nil || now.Sub(*last) < backupLate {
		return err
	}
	since := "No backup has ever been copied away from the server."
	if copied {
		since = "The last backup copied away from the server was made on " + last.In(lusakaLocation).Format("2 January 2006 at 15:04") + "."
	}
	return s.warnAdmins(ctx, now, "backup-uncopied", "Expenses backups are only on the server", since,
		since+" Backups are still being made, but if the server is lost, so are the newer ones.",
		"The server's log says why the copy failed. It is tried again every 15 minutes.")
}
