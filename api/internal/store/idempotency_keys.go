package store

import (
	"context"
	"crypto/md5"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type IdempotencyKey struct {
	ID          string          `json:"id"`
	UserID      string          `json:"userId"`
	Key         string          `json:"key"`
	RequestHash string          `json:"-"`
	Response    json.RawMessage `json:"response"`
	CreatedAt   string          `json:"createdAt"`
}

type IdempotencyKeyStore struct {
	db *pgxpool.Pool
}

func NewIdempotencyKeyStore(db *pgxpool.Pool) *IdempotencyKeyStore {
	return &IdempotencyKeyStore{db: db}
}

// ErrIdempotencyKeyReused is a key the person's client has already used for a
// different request. The web app matches on this wording, so changing it breaks
// how Catch up recognises an SMS that was recorded on an earlier evening.
var ErrIdempotencyKeyReused = errors.New("idempotency key reused with different request")

// ClaimWithTx returns the saved response when this key has already been
// recorded, or nil when the caller should go ahead and record the entry.
//
// The advisory lock is what makes a retry safe while the first attempt is still
// running: the second request waits for the first to commit or roll back, and
// only then looks. Without it both would find nothing and both would save.
// Store the response in the same transaction as the entry; a key saved
// afterwards can be lost, leaving an entry that a retry records twice.
func (s *IdempotencyKeyStore) ClaimWithTx(ctx context.Context, dbTx pgx.Tx, userID, key string, requestBody interface{}) (*IdempotencyKey, error) {
	if _, err := dbTx.Exec(ctx, `
		select pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))
	`, userID, key); err != nil {
		return nil, err
	}

	// Hash request to detect replay attacks with different payloads
	hash := s.hashRequest(requestBody)

	// Try to get existing key
	var existing IdempotencyKey
	err := dbTx.QueryRow(ctx, `
		select id, user_id, key, request_hash, response_json, created_at::text
		from idempotency_keys
		where user_id = $1 and key = $2
	`, userID, key).Scan(
		&existing.ID, &existing.UserID, &existing.Key, &existing.RequestHash, &existing.Response, &existing.CreatedAt,
	)

	if err == nil {
		// Key exists
		if existing.RequestHash != hash {
			// Different request body with same key - reject
			return nil, ErrIdempotencyKeyReused
		}
		// Same request - return cached response
		return &existing, nil
	}

	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	// Key doesn't exist yet - return nil to proceed with request
	return nil, nil
}

// StoreWithTx saves the response for a request alongside what it recorded.
func (s *IdempotencyKeyStore) StoreWithTx(ctx context.Context, dbTx pgx.Tx, userID, key string, requestBody interface{}, response json.RawMessage) error {
	hash := s.hashRequest(requestBody)

	_, err := dbTx.Exec(ctx, `
		insert into idempotency_keys (user_id, key, request_hash, response_json)
		values ($1, $2, $3, $4)
		on conflict (user_id, key) do update
		set response_json = excluded.response_json
	`, userID, key, hash, response)
	return err
}

func (s *IdempotencyKeyStore) hashRequest(v interface{}) string {
	b, _ := json.Marshal(v)
	return fmt.Sprintf("%x", md5.Sum(b))
}
