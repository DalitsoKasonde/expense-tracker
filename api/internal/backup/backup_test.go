package backup

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var testKey = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x42}, 32))

func encrypted(t *testing.T, plaintext []byte) (directory, path string) {
	t.Helper()
	directory = t.TempDir()
	source := filepath.Join(directory, "database.dump")
	path = source + ".enc"
	if err := os.WriteFile(source, plaintext, 0600); err != nil {
		t.Fatal(err)
	}
	size, checksum, err := Encrypt(source, path, testKey)
	if err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if size != int64(len(content)) || len(checksum) != 64 || (len(plaintext) > 0 && bytes.Contains(content, plaintext)) {
		t.Fatal("unexpected size, checksum or readable content")
	}
	return directory, path
}

func TestABackupOpensToWhatWentIn(t *testing.T) {
	for _, plaintext := range [][]byte{nil, []byte("private database backup content"), bytes.Repeat([]byte("0123456789abcdef!"), 100_000)} {
		directory, path := encrypted(t, plaintext)
		out := filepath.Join(directory, "opened.dump")
		if err := Decrypt(path, out, testKey); err != nil {
			t.Fatal(err)
		}
		opened, err := os.ReadFile(out)
		if err != nil || !bytes.Equal(opened, plaintext) {
			t.Errorf("%d bytes came back as %d (%v)", len(plaintext), len(opened), err)
		}
		if info, _ := os.Stat(out); info.Mode().Perm() != 0600 {
			t.Errorf("the opened backup can be read by others: %v", info.Mode())
		}
	}
}

func TestADamagedBackupOrWrongKeyWritesNothing(t *testing.T) {
	directory, path := encrypted(t, []byte("private database backup content"))
	good, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(directory, "opened.dump")
	refused := func(name string, content []byte, key string) {
		t.Helper()
		if err := os.WriteFile(path, content, 0600); err != nil {
			t.Fatal(err)
		}
		if err := Decrypt(path, out, key); err == nil {
			t.Errorf("%s: opened", name)
		}
		if _, err := os.Stat(out); !os.IsNotExist(err) {
			t.Errorf("%s: left a file behind", name)
		}
	}
	for _, position := range []int{0, len(magic), len(magic) + 20, len(good) - 1} {
		damaged := bytes.Clone(good)
		damaged[position] ^= 1
		refused("changed", damaged, testKey)
	}
	refused("cut short", good[:len(good)-1], testKey)
	refused("almost empty", good[:5], testKey)
	refused("other key", good, base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)))
	refused("no key", good, "")
}

func TestOpeningABackupDoesNotReplaceAFile(t *testing.T) {
	directory, path := encrypted(t, []byte("backup"))
	existing := filepath.Join(directory, "keep.dump")
	if err := os.WriteFile(existing, []byte("mine"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Decrypt(path, existing, testKey); err == nil {
		t.Error("an existing file was replaced")
	}
	if content, _ := os.ReadFile(existing); string(content) != "mine" {
		t.Errorf("the file now holds %q", content)
	}
}

func TestEncryptRejectsInvalidKey(t *testing.T) {
	directory := t.TempDir()
	source := filepath.Join(directory, "database.dump")
	if err := os.WriteFile(source, []byte("backup"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Encrypt(source, filepath.Join(directory, "out.enc"), "not-a-valid-key"); err == nil {
		t.Fatal("expected an invalid backup key to be rejected")
	}
}

func TestADumpSaysWhichServerItMeans(t *testing.T) {
	for _, url := range []string{"postgres:///expenses", "postgres://localhost/"} {
		if err := Dump(t.Context(), url, filepath.Join(t.TempDir(), "x.dump")); err == nil || strings.Contains(err.Error(), "pg_dump") {
			t.Errorf("%s: %v, want it refused before running anything", url, err)
		}
	}
}
