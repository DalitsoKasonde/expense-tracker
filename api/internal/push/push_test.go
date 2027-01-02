package push

import (
	"context"
	"crypto/ecdh"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// The worked example in RFC 8291, appendix A.
var example = Device{
	Endpoint: "https://fcm.googleapis.com/fcm/send/abc",
	P256dh:   "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	Auth:     "BTBZMqHH6r4Tts7J_aSIgg",
}

func TestEncryptionMatchesThePublishedExample(t *testing.T) {
	private, _ := decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")
	once, err := ecdh.P256().NewPrivateKey(private)
	if err != nil {
		t.Fatal(err)
	}
	salt, _ := decode("DGv6ra1nlYgDCS1FRnbzlw")
	got, err := encryptWith(example, []byte("When I grow up, I want to be a watermelon"), once, salt)
	want := "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
	if err != nil || base64.RawURLEncoding.EncodeToString(got) != want {
		t.Errorf("%v\n got %s\nwant %s", err, base64.RawURLEncoding.EncodeToString(got), want)
	}
}

func TestOnlyNotificationServicesAreEverCalled(t *testing.T) {
	for _, endpoint := range []string{
		"http://fcm.googleapis.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://fcm.googleapis.com:8080/x", "https://me@fcm.googleapis.com/x",
		"https://fcm.googleapis.com.evil.example/x", "https://evilpush.apple.com/x", "https://evil.example/?fcm.googleapis.com", "", "fcm.googleapis.com",
	} {
		if (Device{endpoint, example.P256dh, example.Auth}).Check() == nil {
			t.Errorf("%q was allowed", endpoint)
		}
	}
	for _, endpoint := range []string{example.Endpoint, "https://web.push.apple.com/Q", "https://updates.push.services.mozilla.com/wpush/v2/g", "https://wns2-par02p.notify.windows.com/w/?token=B"} {
		if err := (Device{endpoint, example.P256dh, example.Auth}).Check(); err != nil {
			t.Errorf("%q: %v", endpoint, err)
		}
	}
	for _, bad := range []Device{{example.Endpoint, "AAAA", example.Auth}, {example.Endpoint, example.P256dh, "AAAA"}} {
		if bad.Check() == nil {
			t.Errorf("keys %+v were allowed", bad)
		}
	}
}

type answerWith func(*http.Request) *http.Response

func (f answerWith) RoundTrip(r *http.Request) (*http.Response, error) { return f(r), nil }

func TestAMessageIsSignedAndSaysHowItWent(t *testing.T) {
	private, err := NewKey()
	if err != nil {
		t.Fatal(err)
	}
	service, err := NewService(private, "https://app.example")
	if err != nil {
		t.Fatal(err)
	}
	status := http.StatusCreated
	var seen *http.Request
	service.client.Transport = answerWith(func(r *http.Request) *http.Response {
		seen = r
		return &http.Response{StatusCode: status, Header: http.Header{"Location": {"https://127.0.0.1/"}}, Body: io.NopCloser(strings.NewReader("why"))}
	})
	send := func() error {
		return service.Send(context.Background(), example, Message{Body: []byte("{}"), TTL: time.Hour, Topic: "today"})
	}
	if err := send(); err != nil {
		t.Fatal(err)
	}
	if seen.Header.Get("TTL") != "3600" || seen.Header.Get("Topic") != "today" || seen.Header.Get("Content-Encoding") != "aes128gcm" {
		t.Errorf("headers: %v", seen.Header)
	}
	signed, key, _ := strings.Cut(strings.TrimPrefix(seen.Header.Get("Authorization"), "vapid t="), ", k=")
	claims := jwt.MapClaims{}
	if _, err := jwt.ParseWithClaims(signed, claims, func(*jwt.Token) (any, error) { return &service.key.PublicKey, nil }, jwt.WithAudience("https://fcm.googleapis.com"), jwt.WithExpirationRequired()); err != nil || key != service.PublicKey() || claims["sub"] != "https://app.example" {
		t.Errorf("%v, key %q, claims %v", err, key, claims)
	}
	for _, status = range []int{404, 410} {
		if err := send(); !errors.Is(err, ErrGone) {
			t.Errorf("%d: %v", status, err)
		}
	}
	for _, status = range []int{302, 403, 500} {
		if err := send(); err == nil || errors.Is(err, ErrGone) || strings.Contains(err.Error(), "/send/abc") {
			t.Errorf("%d: %v", status, err)
		}
	}
}
