package httpapi

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
)

// backupTimeout is far longer than a backup takes. One that is still going after
// it is stuck.
const backupTimeout = 30 * time.Minute

func (s *Server) executeBackup(jobID string) {
	s.backingUp.Lock()
	defer s.backingUp.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), backupTimeout)
	defer cancel()
	if err := s.admin.StartBackup(ctx, jobID); err != nil {
		return
	}
	// Not with ctx, which may have run out: that has to be recorded too.
	fail := func(message string, cause error) {
		// The console only says that it failed; the reason is for whoever runs the server.
		log.Printf("backup %s: %s: %v", jobID, message, cause)
		recording, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := s.admin.FailBackup(recording, jobID, message); err != nil {
			log.Printf("backup %s: could not record that it failed: %v", jobID, err)
		}
	}
	if err := os.MkdirAll(s.config.BackupDir, 0700); err != nil {
		fail("could not prepare backup storage", err)
		return
	}
	databaseBytes, err := s.admin.DatabaseSize(ctx)
	if err != nil {
		fail("database export failed", err)
		return
	}
	free, err := backup.FreeSpace(s.config.BackupDir)
	if err != nil {
		fail("could not prepare backup storage", err)
		return
	}
	if !roomForBackup(free, databaseBytes) {
		fail("not enough free disk space", fmt.Errorf("%d bytes free, for a database of %d", free, databaseBytes))
		return
	}
	temporary, err := os.CreateTemp(s.config.BackupDir, unencryptedPattern)
	if err != nil {
		fail("could not prepare backup file", err)
		return
	}
	temporaryPath := temporary.Name()
	_ = temporary.Chmod(0600)
	_ = temporary.Close()
	defer os.Remove(temporaryPath)

	if err := backup.Dump(ctx, s.config.DatabaseURL, temporaryPath); err != nil {
		fail("database export failed", err)
		return
	}
	fileName := "expenses-" + time.Now().UTC().Format("20060102T150405Z") + "-" + jobID + ".dump.enc"
	finalPath := filepath.Join(s.config.BackupDir, fileName)
	size, checksum, err := backup.Encrypt(temporaryPath, finalPath, s.config.BackupEncryptionKey)
	if err != nil {
		_ = os.Remove(finalPath)
		fail("backup encryption failed", err)
		return
	}
	if err := s.admin.CompleteBackup(ctx, jobID, fileName, size, checksum); err != nil {
		_ = os.Remove(finalPath)
		fail("could not record the finished backup", err)
	}
}
