// Package push sends notifications to phones and browsers through the service
// each of them uses (Web Push: RFC 8030, 8291 and 8292). The message is
// encrypted for the one browser it is for, so the service cannot read it.
package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// ErrGone means the browser no longer wants notifications: it was uninstalled,
// or they were turned off there. It will not change its mind.
var ErrGone = errors.New("this device no longer takes notifications")

const (
	recordSize = 4096
	// A service need not take a larger message than this, encrypted.
	maxMessage = recordSize - 86 - 17
)

// The services browsers use. An address comes from whoever is signed in, and
// this server must not be made to call anything else, such as its own network.
var services = []string{"fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com"}
var serviceDomains = []string{".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"}

// Device is where to send, and how to encrypt for it.
type Device struct{ Endpoint, P256dh, Auth string }

type Message struct {
	Body []byte
	// How long to keep trying a phone that is off.
	TTL time.Duration
	// A newer message with the same topic replaces one not yet delivered.
	Topic string
}

type Sender interface {
	PublicKey() string
	Send(ctx context.Context, device Device, message Message) error
}

func decode(text string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(text, "="))
}

// Check says whether a device is one that could be sent to.
func (d Device) Check() error {
	address, err := url.Parse(d.Endpoint)
	if err != nil || address.Scheme != "https" || address.User != nil || address.Port() != "" || len(d.Endpoint) > 1000 {
		return errors.New("this is not the address of a notification service")
	}
	host := strings.ToLower(address.Hostname())
	if !slices.Contains(services, host) && !slices.ContainsFunc(serviceDomains, func(domain string) bool { return strings.HasSuffix(host, domain) }) {
		return errors.New("this browser's notification service is not supported")
	}
	_, _, err = d.keys()
	return err
}

func (d Device) keys() (*ecdh.PublicKey, []byte, error) {
	point, err := decode(d.P256dh)
	if err != nil {
		return nil, nil, errors.New("this browser's key cannot be read")
	}
	public, err := ecdh.P256().NewPublicKey(point)
	if err != nil {
		return nil, nil, errors.New("this browser's key cannot be read")
	}
	secret, err := decode(d.Auth)
	if err != nil || len(secret) != 16 {
		return nil, nil, errors.New("this browser's key cannot be read")
	}
	return public, secret, nil
}

// NewKey makes the key that says which server a message is from.
func NewKey() (string, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", err
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(key)
	return base64.RawURLEncoding.EncodeToString(encoded), err
}

type Service struct {
	key    *ecdsa.PrivateKey
	public string
	// Who a notification service can turn to about this server.
	contact string
	client  *http.Client
}

func NewService(privateKey, contact string) (*Service, error) {
	encoded, err := decode(privateKey)
	if err != nil {
		return nil, err
	}
	parsed, err := x509.ParsePKCS8PrivateKey(encoded)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("not a key for notifications")
	}
	public, err := key.PublicKey.ECDH()
	if err != nil {
		return nil, err
	}
	return &Service{
		key: key, public: base64.RawURLEncoding.EncodeToString(public.Bytes()), contact: contact,
		client: &http.Client{
			Timeout: 15 * time.Second,
			// Followed, a redirect could lead anywhere.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

func (s *Service) PublicKey() string { return s.public }

func (s *Service) Send(ctx context.Context, device Device, message Message) error {
	if err := device.Check(); err != nil {
		return err
	}
	body, err := encrypt(device, message.Body)
	if err != nil {
		return err
	}
	address, err := url.Parse(device.Endpoint)
	if err != nil {
		return err
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{
		"aud": address.Scheme + "://" + address.Host, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": s.contact,
	}).SignedString(s.key)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, device.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "vapid t="+token+", k="+s.public)
	request.Header.Set("Content-Type", "application/octet-stream")
	request.Header.Set("Content-Encoding", "aes128gcm")
	request.Header.Set("TTL", strconv.Itoa(int(message.TTL.Seconds())))
	// Without it a phone lying still may hold the morning's message for hours.
	request.Header.Set("Urgency", "high")
	if message.Topic != "" {
		request.Header.Set("Topic", message.Topic)
	}
	response, err := s.client.Do(request)
	if err != nil {
		// The address in the error is all anyone needs to send to this phone.
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return fmt.Errorf("%s: %w", address.Host, err)
	}
	defer response.Body.Close()
	switch {
	case response.StatusCode >= 200 && response.StatusCode < 300:
		return nil
	case response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusGone:
		return ErrGone
	}
	reason, _ := io.ReadAll(io.LimitReader(response.Body, 200))
	return fmt.Errorf("%s answered %d: %q", address.Host, response.StatusCode, reason)
}

func encrypt(device Device, plain []byte) ([]byte, error) {
	once, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	return encryptWith(device, plain, once, salt)
}

// encryptWith is RFC 8291, in the single record a notification always fits.
func encryptWith(device Device, plain []byte, once *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	if len(plain) > maxMessage {
		return nil, fmt.Errorf("a notification of %d bytes is too long", len(plain))
	}
	theirs, auth, err := device.keys()
	if err != nil {
		return nil, err
	}
	shared, err := once.ECDH(theirs)
	if err != nil {
		return nil, err
	}
	ours := once.PublicKey().Bytes()
	secret, err := hkdf.Key(sha256.New, shared, auth, "WebPush: info\x00"+string(theirs.Bytes())+string(ours), 32)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, secret, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	sealer, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	header := binary.BigEndian.AppendUint32(slices.Clone(salt), recordSize)
	header = append(append(header, byte(len(ours))), ours...)
	// The 2 marks the last record.
	return sealer.Seal(header, nonce, append(slices.Clone(plain), 2), nil), nil
}
