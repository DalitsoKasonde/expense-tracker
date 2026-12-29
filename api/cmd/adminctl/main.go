package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/backup"
	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/database"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func main() {
	if len(os.Args) > 1 {
		decryptBackup(os.Args[1:])
		return
	}
	createSystemAdmin()
}

// decryptBackup needs the key and the file but no database, so a backup can be
// opened on another machine after the server is gone.
func decryptBackup(args []string) {
	if len(args) != 3 || args[0] != "decrypt-backup" {
		log.Fatal("usage: adminctl decrypt-backup <backup.dump.enc> <new-file.dump>, with BACKUP_ENCRYPTION_KEY set")
	}
	if err := backup.Decrypt(args[1], args[2], os.Getenv("BACKUP_ENCRYPTION_KEY")); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("checked and decrypted to %s; it is not protected, so delete it when you are done\n", args[2])
}

func createSystemAdmin() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}
	email := strings.ToLower(strings.TrimSpace(os.Getenv("SYSTEM_ADMIN_EMAIL")))
	password := os.Getenv("SYSTEM_ADMIN_PASSWORD")
	displayName := strings.TrimSpace(os.Getenv("SYSTEM_ADMIN_DISPLAY_NAME"))
	if displayName == "" {
		displayName = "System administrator"
	}
	if email == "" || password == "" {
		log.Fatal("SYSTEM_ADMIN_EMAIL and SYSTEM_ADMIN_PASSWORD are required")
	}
	if err := auth.ValidatePassword(password); err != nil {
		log.Fatal(err)
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	user, err := store.NewUserStore(db).CreateSystemAdmin(ctx, email, hash, displayName)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("created system administrator %s\n", user.ID)
}
