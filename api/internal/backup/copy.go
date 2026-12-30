package backup

import (
	"context"
	"crypto/hmac"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Storage is a bucket at another company, spoken to as Amazon S3 is. Backblaze B2
// and most others understand that, so changing company changes only the settings.
type Storage struct {
	Endpoint, Bucket, KeyID, Secret string
}

// Configured is false when nothing is set, and an error when only some of it is:
// someone who set three of the four believes that copies are being made.
func (s Storage) Configured() (bool, error) {
	set := 0
	for _, value := range []string{s.Endpoint, s.Bucket, s.KeyID, s.Secret} {
		if value != "" {
			set++
		}
	}
	if set == 0 {
		return false, nil
	}
	if set < 4 {
		return false, errors.New("the address, bucket, key and secret of the backup storage must all be set")
	}
	address, err := url.Parse(s.Endpoint)
	if err != nil || address.Host == "" || strings.Trim(address.Path, "/") != "" {
		return false, errors.New("the address of the backup storage is not valid")
	}
	if address.Scheme != "https" && address.Hostname() != "127.0.0.1" {
		return false, errors.New("the address of the backup storage must start with https://")
	}
	return true, nil
}

// Copy uploads an encrypted backup. The file is first compared with the checksum
// taken when it was made, so that a damaged one is not kept as a good one, and
// the storage refuses an upload that does not arrive whole.
//
// It only ever adds files, so the key needs no permission to read or delete, and
// whoever breaks into this server cannot use it to destroy the copies.
func (s Storage) Copy(ctx context.Context, path, checksum string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	whole, inTransit := sha256.New(), md5.New()
	size, err := io.Copy(io.MultiWriter(whole, inTransit), file)
	if err != nil {
		return err
	}
	if hex.EncodeToString(whole.Sum(nil)) != checksum {
		return errors.New("the file has changed since it was made")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}

	address := strings.TrimRight(s.Endpoint, "/") + "/" + url.PathEscape(s.Bucket) + "/" + url.PathEscape(filepath.Base(path))
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, address, io.NopCloser(file))
	if err != nil {
		return err
	}
	request.ContentLength = size
	request.Header.Set("Content-Type", "application/octet-stream")
	request.Header.Set("Content-MD5", base64.StdEncoding.EncodeToString(inTransit.Sum(nil)))
	request.Header.Set("X-Amz-Content-Sha256", checksum)
	s.sign(request, time.Now())

	// Following a redirect would send the backup somewhere that was not chosen.
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		reason, _ := io.ReadAll(io.LimitReader(response.Body, 500))
		return fmt.Errorf("the backup storage answered %s: %s", response.Status, reason)
	}
	return nil
}

// region is part of the signature. It is in the address, as in
// s3.eu-central-003.backblazeb2.com; those without one accept "auto".
func (s Storage) region() string {
	address, err := url.Parse(s.Endpoint)
	if err != nil {
		return "auto"
	}
	if parts := strings.Split(address.Hostname(), "."); len(parts) == 4 && parts[0] == "s3" {
		return parts[1]
	}
	return "auto"
}

// sign adds AWS Signature Version 4 over the address and every header.
func (s Storage) sign(request *http.Request, at time.Time) {
	stamp := at.UTC().Format("20060102T150405Z")
	request.Header.Set("X-Amz-Date", stamp)

	headers := map[string]string{"host": request.URL.Host}
	for name, values := range request.Header {
		headers[strings.ToLower(name)] = strings.TrimSpace(values[0])
	}
	var names []string
	for name := range headers {
		names = append(names, name)
	}
	slices.Sort(names)
	var listed strings.Builder
	for _, name := range names {
		listed.WriteString(name + ":" + headers[name] + "\n")
	}
	signed := strings.Join(names, ";")

	canonical := strings.Join([]string{request.Method, request.URL.EscapedPath(), "", listed.String(), signed, headers["x-amz-content-sha256"]}, "\n")
	digest := sha256.Sum256([]byte(canonical))
	scope := stamp[:8] + "/" + s.region() + "/s3/aws4_request"
	key := []byte("AWS4" + s.Secret)
	for _, part := range append(strings.Split(scope, "/"), "AWS4-HMAC-SHA256\n"+stamp+"\n"+scope+"\n"+hex.EncodeToString(digest[:])) {
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(part))
		key = mac.Sum(nil)
	}
	request.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%x", s.KeyID, scope, signed, key))
}
