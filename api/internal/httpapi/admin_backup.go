package httpapi

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
)

func (s *Server) executeBackup(jobID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if err := s.admin.StartBackup(ctx, jobID); err != nil {
		return
	}
	if err := os.MkdirAll(s.config.BackupDir, 0700); err != nil {
		_ = s.admin.FailBackup(ctx, jobID, "could not prepare backup storage")
		return
	}
	temporary, err := os.CreateTemp(s.config.BackupDir, ".database-*.dump")
	if err != nil {
		_ = s.admin.FailBackup(ctx, jobID, "could not prepare backup file")
		return
	}
	temporaryPath := temporary.Name()
	_ = temporary.Chmod(0600)
	_ = temporary.Close()
	defer os.Remove(temporaryPath)

	if err := backup.Dump(ctx, s.config.DatabaseURL, temporaryPath); err != nil {
		// The console only says that it failed; the reason is for whoever runs the server.
		log.Printf("backup %s: %v", jobID, err)
		_ = s.admin.FailBackup(ctx, jobID, "database export failed")
		return
	}
	fileName := "expenses-" + time.Now().UTC().Format("20060102T150405Z") + "-" + jobID + ".dump.enc"
	finalPath := filepath.Join(s.config.BackupDir, fileName)
	size, checksum, err := backup.Encrypt(temporaryPath, finalPath, s.config.BackupEncryptionKey)
	if err != nil {
		log.Printf("backup %s: %v", jobID, err)
		_ = os.Remove(finalPath)
		_ = s.admin.FailBackup(ctx, jobID, "backup encryption failed")
		return
	}
	if err := s.admin.CompleteBackup(ctx, jobID, fileName, size, checksum); err != nil {
		_ = os.Remove(finalPath)
	}
}
