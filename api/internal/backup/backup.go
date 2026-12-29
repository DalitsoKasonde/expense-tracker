// Package backup makes encrypted copies of the database and opens them again.
package backup

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"strings"
)

const magic = "EXPBACKUP1"

// Dump exports a database with pg_dump, which has to be at least as new as the
// server: an older one refuses to run.
func Dump(ctx context.Context, databaseURL, destination string) error {
	parsed, err := url.Parse(databaseURL)
	if err != nil {
		return err
	}
	database := strings.TrimPrefix(parsed.Path, "/")
	if database == "" {
		return errors.New("database name is missing")
	}
	args := []string{"--format=custom", "--no-owner", "--no-acl", "--file", destination, "--dbname", database}
	// Always said outright: left out, pg_dump would quietly use whichever server
	// this machine has by default.
	host := parsed.Hostname()
	if host == "" {
		host = parsed.Query().Get("host")
	}
	if host == "" {
		return errors.New("database host is missing")
	}
	args = append(args, "--host", host)
	if parsed.Port() != "" {
		args = append(args, "--port", parsed.Port())
	}
	if parsed.User != nil && parsed.User.Username() != "" {
		args = append(args, "--username", parsed.User.Username())
	}
	command := exec.CommandContext(ctx, "pg_dump", args...)
	command.Env = append(os.Environ(), "PGCONNECT_TIMEOUT=10")
	if parsed.User != nil {
		if password, ok := parsed.User.Password(); ok {
			command.Env = append(command.Env, "PGPASSWORD="+password)
		}
	}
	if sslMode := parsed.Query().Get("sslmode"); sslMode != "" {
		command.Env = append(command.Env, "PGSSLMODE="+sslMode)
	}
	var problem bytes.Buffer
	command.Stderr = &problem
	if err := command.Run(); err != nil {
		return fmt.Errorf("pg_dump: %w: %s", err, strings.TrimSpace(problem.String()))
	}
	return nil
}

// Encrypt writes an encrypted, tamper-evident copy of a file, and returns the
// copy's size and SHA-256 checksum.
func Encrypt(source, destination, encodedKey string) (int64, string, error) {
	encKey, macKey, err := keys(encodedKey)
	if err != nil {
		return 0, "", err
	}
	block, err := aes.NewCipher(encKey)
	if err != nil {
		return 0, "", err
	}
	iv := make([]byte, aes.BlockSize)
	if _, err := rand.Read(iv); err != nil {
		return 0, "", err
	}
	in, err := os.Open(source)
	if err != nil {
		return 0, "", err
	}
	defer in.Close()
	out, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return 0, "", err
	}
	ok := false
	defer func() {
		_ = out.Close()
		if !ok {
			_ = os.Remove(destination)
		}
	}()
	header := append([]byte(magic), iv...)
	mac := hmac.New(sha256.New, macKey)
	if _, err := out.Write(header); err != nil {
		return 0, "", err
	}
	_, _ = mac.Write(header)
	streamWriter := &cipher.StreamWriter{S: cipher.NewCTR(block, iv), W: io.MultiWriter(out, mac)}
	if _, err := io.Copy(streamWriter, in); err != nil {
		return 0, "", err
	}
	if _, err := out.Write(mac.Sum(nil)); err != nil {
		return 0, "", err
	}
	if err := out.Sync(); err != nil {
		return 0, "", err
	}
	if err := out.Close(); err != nil {
		return 0, "", err
	}
	ok = true
	file, err := os.Open(destination)
	if err != nil {
		return 0, "", err
	}
	defer file.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return 0, "", err
	}
	return size, hex.EncodeToString(hash.Sum(nil)), nil
}

func deriveKey(master []byte, purpose string) []byte {
	mac := hmac.New(sha256.New, master)
	_, _ = io.WriteString(mac, "expenses-backup-"+purpose+"-v1")
	return mac.Sum(nil)
}

func keys(encodedKey string) (encryption, authentication []byte, err error) {
	masterKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encodedKey))
	if err != nil || len(masterKey) != 32 {
		return nil, nil, errors.New("backup key must be 32 base64-encoded bytes")
	}
	return deriveKey(masterKey, "encryption"), deriveKey(masterKey, "authentication"), nil
}

// Decrypt turns an encrypted backup back into the file pg_restore reads. The
// whole backup is checked first, so a damaged one or the wrong key writes nothing.
// It never replaces an existing file.
func Decrypt(source, destination, encodedKey string) (err error) {
	encKey, macKey, err := keys(encodedKey)
	if err != nil {
		return err
	}
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	headerSize := int64(len(magic) + aes.BlockSize)
	bodySize := info.Size() - headerSize - sha256.Size
	header := make([]byte, headerSize)
	if bodySize < 0 {
		return errNotABackup
	}
	if _, err := io.ReadFull(in, header); err != nil {
		return err
	}
	if string(header[:len(magic)]) != magic {
		return errNotABackup
	}

	mac := hmac.New(sha256.New, macKey)
	_, _ = mac.Write(header)
	if _, err := io.CopyN(mac, in, bodySize); err != nil {
		return err
	}
	tag := make([]byte, sha256.Size)
	if _, err := io.ReadFull(in, tag); err != nil {
		return err
	}
	if !hmac.Equal(tag, mac.Sum(nil)) {
		return errors.New("the backup is damaged, or this is not the key it was made with")
	}

	if _, err := in.Seek(headerSize, io.SeekStart); err != nil {
		return err
	}
	block, err := aes.NewCipher(encKey)
	if err != nil {
		return err
	}
	out, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := out.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			_ = os.Remove(destination)
		}
	}()
	reader := &cipher.StreamReader{S: cipher.NewCTR(block, header[len(magic):]), R: io.LimitReader(in, bodySize)}
	if _, err := io.Copy(out, reader); err != nil {
		return err
	}
	return out.Sync()
}

var errNotABackup = errors.New("this file is not an encrypted Expenses backup")
