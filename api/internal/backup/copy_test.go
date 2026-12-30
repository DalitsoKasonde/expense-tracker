package backup

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The worked example in Amazon's own documentation, "PUT Object" under
// "Signature Calculations for the Authorization Header".
func TestTheSignatureIsTheOneAmazonPublishes(t *testing.T) {
	request, err := http.NewRequest("PUT", "https://examplebucket.s3.amazonaws.com/test%24file.text", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Date", "Fri, 24 May 2013 00:00:00 GMT")
	request.Header.Set("X-Amz-Storage-Class", "REDUCED_REDUNDANCY")
	request.Header.Set("X-Amz-Content-Sha256", "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072")
	storage := Storage{Endpoint: "https://s3.us-east-1.amazonaws.com", KeyID: "AKIAIOSFODNN7EXAMPLE", Secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}
	storage.sign(request, time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC))
	if got := request.Header.Get("Authorization"); !strings.HasSuffix(got, "Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd") {
		t.Error(got)
	}
}

func TestACopyIsTheWholeEncryptedFile(t *testing.T) {
	content := bytes.Repeat([]byte("encrypted"), 10_000)
	path := filepath.Join(t.TempDir(), "expenses-1.dump.enc")
	if err := os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	var got []byte
	var method, address, sum string
	answer := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ = io.ReadAll(r.Body)
		method, address, sum = r.Method, r.URL.Path, r.Header.Get("Content-MD5")
		w.Header().Set("Location", "/elsewhere")
		w.WriteHeader(answer)
	}))
	defer server.Close()
	storage := Storage{Endpoint: server.URL, Bucket: "copies", KeyID: "id", Secret: "very-secret"}

	if err := storage.Copy(context.Background(), path, strings.Repeat("0", 64)); err == nil || got != nil {
		t.Fatalf("a file that is not the one that was made was sent: %v", err)
	}
	made := sha256.Sum256(content)
	right := hex.EncodeToString(made[:])
	if err := storage.Copy(context.Background(), path, right); err != nil {
		t.Fatal(err)
	}
	want := md5.Sum(content)
	if method != "PUT" || address != "/copies/expenses-1.dump.enc" || !bytes.Equal(got, content) || sum != base64.StdEncoding.EncodeToString(want[:]) {
		t.Errorf("%s %s, %d bytes, %s", method, address, len(got), sum)
	}
	for _, answer = range []int{http.StatusForbidden, http.StatusTemporaryRedirect} {
		err := storage.Copy(context.Background(), path, right)
		if err == nil || strings.Contains(err.Error(), "very-secret") {
			t.Errorf("%d: %v", answer, err)
		}
	}
}

func TestHalfTheSettingsAreAMistakeAndNoneAreAChoice(t *testing.T) {
	full := Storage{Endpoint: "https://s3.eu-central-003.backblazeb2.com", Bucket: "b", KeyID: "k", Secret: "s"}
	for name, test := range map[string]struct {
		storage Storage
		on, bad bool
	}{
		"none":       {Storage{}, false, false},
		"all":        {full, true, false},
		"no secret":  {Storage{Endpoint: full.Endpoint, Bucket: "b", KeyID: "k"}, false, true},
		"unsafe":     {Storage{Endpoint: "http://s3.example.com", Bucket: "b", KeyID: "k", Secret: "s"}, false, true},
		"no address": {Storage{Endpoint: "s3.example.com", Bucket: "b", KeyID: "k", Secret: "s"}, false, true},
	} {
		if on, err := test.storage.Configured(); on != test.on || (err != nil) != test.bad {
			t.Errorf("%s: %v %v", name, on, err)
		}
	}
	if region := full.region(); region != "eu-central-003" {
		t.Error(region)
	}
}
