package store

import (
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrNotFound               = errors.New("resource not found")
	ErrConflict               = errors.New("resource conflict")
	ErrAccountHasBalance      = errors.New("account still has balance")
	ErrAccountNeeded          = errors.New("account belongs to a loan or savings group")
	ErrAccountHasTransactions = errors.New("account already has transactions")
	ErrAssetIdentityLocked    = errors.New("an investment cannot change currency or type once it has a history")
	ErrAccountCurrencyLocked  = errors.New("account currency cannot change once it has transactions")
	ErrLoanPartlyRepaid       = errors.New("money lent has already been partly repaid")
	ErrEntryAccountClosed     = errors.New("entry belongs to a closed account")
	ErrEntryMoved             = errors.New("entry was moved to another account meanwhile")
	ErrAssetHasActivity       = errors.New("asset has activity beyond purchases")
)

// ValidationError is input the person can fix, with a message written for
// them. Handlers show it as is; anything else is an internal failure whose
// text must not reach the screen.
type ValidationError struct{ message string }

func (e ValidationError) Error() string { return e.message }

func invalid(format string, args ...any) error {
	return ValidationError{message: fmt.Sprintf(format, args...)}
}

// IsInvalidReference reports whether the database refused a row because of what
// it contained: a category or business deleted since the form was filled in, or
// an id or date that is not one. Sending the same thing again can never work, so
// callers must answer 4xx, or an offline queue would retry it forever.
func IsInvalidReference(err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return false
	}
	switch pgErr.Code {
	case "23503", "23514", "22P02", "22007", "22008":
		return true
	}
	return false
}

func normalizeWriteError(err error) error {
	if err == nil {
		return nil
	}

	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}

	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrConflict
	}

	return err
}

func normalizeExecResult(tag pgconn.CommandTag, err error) error {
	if err != nil {
		return normalizeWriteError(err)
	}

	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}

	return nil
}
