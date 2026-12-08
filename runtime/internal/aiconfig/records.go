package aiconfig

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"sync/atomic"
	"time"

	v1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
)

var lastAllocatedRevision atomic.Uint64

func nextInitialRevision() uint64 {
	now := time.Now().UnixMicro()
	floor := uint64(1)
	if now > 1 {
		floor = uint64(now)
	}
	for {
		prev := lastAllocatedRevision.Load()
		next := floor
		if prev >= next {
			next = prev + 1
		}
		if next == 0 {
			next = 1
		}
		if lastAllocatedRevision.CompareAndSwap(prev, next) {
			return next
		}
	}
}

func advanceRevisionFloor(rev uint64) {
	for {
		prev := lastAllocatedRevision.Load()
		if prev >= rev {
			return
		}
		if lastAllocatedRevision.CompareAndSwap(prev, rev) {
			return
		}
	}
}

var ErrRecordInvalid = errors.New("invalid AIConfig slot operation")
var ErrRecordMissing = errors.New("AIConfig slot is missing")

const DefaultSlotID = "main"

const maxSlotsPerAppOwner = 64

var slotIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

type RecordSnapshot struct {
	Config  *v1.AIConfig
	Record  *v1.AppAIConfigRecord
	Records []*v1.AppAIConfigRecord
}

func (s RecordSnapshot) Revision() string {
	if s.Record == nil {
		return InitialRevision
	}
	return s.Record.Revision
}

type RecordStore interface {
	ReadRecord(ctx context.Context, account string, owner *v1.AIConfigOwner, slotID string, list bool) (RecordSnapshot, error)
	OverwriteSlot(ctx context.Context, account string, slotID string, expected string, config *v1.AIConfig) (RecordSnapshot, bool, error)
	DeleteSlot(ctx context.Context, account string, owner *v1.AIConfigOwner, slotID string, expected string) (RecordSnapshot, bool, error)
	SeedMissingSlots(ctx context.Context, account string, owner *v1.AIConfigOwner, entries map[string]*v1.AIConfig) (seeded []string, existing []string, err error)
}

type records map[string]memoryRow

func ValidSlotID(slotID string) bool {
	return slotIDPattern.MatchString(slotID)
}

func NormalizeSlotID(raw string) (string, error) {
	if raw == "" {
		return DefaultSlotID, nil
	}
	if !ValidSlotID(raw) {
		return "", ErrRecordInvalid
	}
	return raw, nil
}

func normalizeOwnerSlotID(ownerKind int32, raw string) (string, error) {
	slotID, err := NormalizeSlotID(raw)
	if err != nil {
		return "", err
	}
	if ownerKind != storeOwnerKindApp && slotID != DefaultSlotID {
		return "", ErrRecordInvalid
	}
	return slotID, nil
}

func (rr records) snapshot(slotID string, directory bool) RecordSnapshot {
	var out RecordSnapshot
	for k, v := range rr {
		meta := &v1.AppAIConfigRecord{SlotId: k, Revision: encodeRevision(v.revision)}
		if k == slotID {
			out.Record = meta
			out.Config = cloneConfig(v.config)
		}
		if directory {
			out.Records = append(out.Records, meta)
		}
	}
	sort.Slice(out.Records, func(i, j int) bool { return out.Records[i].SlotId < out.Records[j].SlotId })
	return out
}

func (rr records) overwriteSlot(key storeKey, slotID string, expected uint64, candidate *v1.AIConfig) (RecordSnapshot, bool, error) {
	for _, r := range rr {
		if r.revision == 0 {
			return RecordSnapshot{}, false, ErrInvalidPersistedConfig
		}
	}
	row, found := rr[slotID]
	if found && row.revision != expected || !found && expected != 0 {
		return rr.snapshot(slotID, false), false, nil
	}
	if !found {
		if key.ownerKind == storeOwnerKindApp && len(rr) >= maxSlotsPerAppOwner {
			return RecordSnapshot{}, false, ErrRecordInvalid
		}
		rr[slotID] = memoryRow{config: candidate, revision: nextInitialRevision()}
		return rr.snapshot(slotID, false), true, nil
	}
	if proto.Equal(row.config, candidate) {
		return rr.snapshot(slotID, false), true, nil
	}
	row.revision++
	if row.revision == 0 {
		return RecordSnapshot{}, false, ErrRecordInvalid
	}
	advanceRevisionFloor(row.revision)
	row.config = candidate
	rr[slotID] = row
	return rr.snapshot(slotID, false), true, nil
}

func (rr records) deleteSlot(key storeKey, slotID string, expected uint64) (RecordSnapshot, bool, error) {
	if key.ownerKind != storeOwnerKindApp {
		return RecordSnapshot{}, false, ErrRecordInvalid
	}
	for _, r := range rr {
		if r.revision == 0 {
			return RecordSnapshot{}, false, ErrInvalidPersistedConfig
		}
	}
	row, found := rr[slotID]
	if !found {
		return RecordSnapshot{}, false, ErrRecordMissing
	}
	if row.revision != expected {
		return rr.snapshot(slotID, false), false, nil
	}
	advanceRevisionFloor(row.revision)
	delete(rr, slotID)
	return RecordSnapshot{}, true, nil
}

func checkedSlotWrite(account, rawSlotID, expected string, config *v1.AIConfig) (storeKey, string, uint64, *v1.AIConfig, error) {
	c, e := Canonicalize(config)
	if e != nil {
		return storeKey{}, "", 0, nil, e
	}
	k, e := canonicalStoreKey(account, c.Owner)
	if e != nil {
		return k, "", 0, nil, e
	}
	slotID, e := normalizeOwnerSlotID(k.ownerKind, rawSlotID)
	if e != nil {
		return k, "", 0, nil, e
	}
	rev, e := parseRevision(expected)
	return k, slotID, rev, c, e
}

func (s *MemoryStore) ownerRecords(k storeKey) records {
	rr := records{}
	for key, row := range s.rows {
		slotID := key.slotID
		key.slotID = ""
		if key == k {
			rr[slotID] = row
		}
	}
	return rr
}

func (s *MemoryStore) ReadRecord(ctx context.Context, account string, owner *v1.AIConfigOwner, rawSlotID string, list bool) (RecordSnapshot, error) {
	if err := ctx.Err(); err != nil {
		return RecordSnapshot{}, err
	}
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return RecordSnapshot{}, e
	}
	slotID, e := normalizeOwnerSlotID(k.ownerKind, rawSlotID)
	if e != nil {
		return RecordSnapshot{}, e
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.ownerRecords(k).snapshot(slotID, list), nil
}

func (s *MemoryStore) OverwriteSlot(ctx context.Context, account, rawSlotID, expected string, config *v1.AIConfig) (RecordSnapshot, bool, error) {
	if err := ctx.Err(); err != nil {
		return RecordSnapshot{}, false, err
	}
	k, slotID, rev, c, e := checkedSlotWrite(account, rawSlotID, expected, config)
	if e != nil {
		return RecordSnapshot{}, false, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rr := s.ownerRecords(k)
	out, ok, e := rr.overwriteSlot(k, slotID, rev, c)
	if e == nil && ok {
		k.slotID = slotID
		s.rows[k] = rr[slotID]
	}
	return out, ok, e
}

func (s *MemoryStore) DeleteSlot(ctx context.Context, account string, owner *v1.AIConfigOwner, rawSlotID, expected string) (RecordSnapshot, bool, error) {
	if err := ctx.Err(); err != nil {
		return RecordSnapshot{}, false, err
	}
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return RecordSnapshot{}, false, e
	}
	if k.ownerKind != storeOwnerKindApp || !ValidSlotID(rawSlotID) {
		return RecordSnapshot{}, false, ErrRecordInvalid
	}
	rev, e := parseRevision(expected)
	if e != nil {
		return RecordSnapshot{}, false, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rr := s.ownerRecords(k)
	out, ok, e := rr.deleteSlot(k, rawSlotID, rev)
	if e == nil && ok {
		k.slotID = rawSlotID
		delete(s.rows, k)
	}
	return out, ok, e
}

func (s *MemoryStore) SeedMissingSlots(ctx context.Context, account string, owner *v1.AIConfigOwner, entries map[string]*v1.AIConfig) ([]string, []string, error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return nil, nil, e
	}
	if k.ownerKind != storeOwnerKindApp {
		return nil, nil, ErrRecordInvalid
	}
	normalized, slotIDs, e := prepareSeedEntries(account, k, entries)
	if e != nil {
		return nil, nil, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rr := s.ownerRecords(k)
	seeded := make([]string, 0, len(slotIDs))
	existing := make([]string, 0, len(slotIDs))
	newCount := 0
	for _, slotID := range slotIDs {
		if _, exists := rr[slotID]; exists {
			existing = append(existing, slotID)
		} else {
			newCount++
		}
	}
	if len(rr)+newCount > maxSlotsPerAppOwner {
		return nil, nil, ErrRecordInvalid
	}
	for _, slotID := range slotIDs {
		if _, exists := rr[slotID]; exists {
			continue
		}
		row := memoryRow{config: normalized[slotID], revision: nextInitialRevision()}
		k.slotID = slotID
		s.rows[k] = row
		seeded = append(seeded, slotID)
	}
	return seeded, existing, nil
}

func prepareSeedEntries(account string, expectedKey storeKey, entries map[string]*v1.AIConfig) (map[string]*v1.AIConfig, []string, error) {
	slotIDs := make([]string, 0, len(entries))
	normalized := make(map[string]*v1.AIConfig, len(entries))
	for rawSlotID, cfg := range entries {
		slotID, err := NormalizeSlotID(rawSlotID)
		if err != nil {
			return nil, nil, err
		}
		if _, dup := normalized[slotID]; dup {
			return nil, nil, ErrRecordInvalid
		}
		canonical, err := Canonicalize(cfg)
		if err != nil {
			return nil, nil, err
		}
		actualKey, err := canonicalStoreKey(account, canonical.GetOwner())
		if err != nil || actualKey != expectedKey {
			return nil, nil, ErrRecordInvalid
		}
		normalized[slotID] = canonical
		slotIDs = append(slotIDs, slotID)
	}
	sort.Strings(slotIDs)
	return normalized, slotIDs, nil
}

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readSQLRecords(ctx context.Context, db queryer, k storeKey, slotID string, all bool) (records, error) {
	query := "SELECT slot_id,revision,config_blob FROM runtime_ai_config WHERE account_namespace=? AND owner_kind=? AND owner_id=?"
	args := []any{k.accountNamespace, k.ownerKind, k.ownerID}
	if !all {
		query += " AND slot_id=?"
		args = append(args, slotID)
	}
	rs, e := db.QueryContext(ctx, query, args...)
	if e != nil {
		return nil, e
	}
	defer func() { _ = rs.Close() }()
	rr := records{}
	for rs.Next() {
		var r memoryRow
		var id string
		var raw []byte
		if e = rs.Scan(&id, &r.revision, &raw); e != nil {
			return nil, e
		}
		if r.revision == 0 || !ValidSlotID(id) {
			return nil, invalidPersistedConfig("invalid slot metadata")
		}
		c := &v1.AIConfig{}
		if e = proto.Unmarshal(raw, c); e != nil {
			return nil, invalidPersistedConfig("decode: %v", e)
		}
		r.config, e = Canonicalize(c)
		if e != nil {
			return nil, invalidPersistedConfig("invalid config: %v", e)
		}
		actual, e := canonicalStoreKey(k.accountNamespace, r.config.Owner)
		if e != nil || actual != k {
			return nil, invalidPersistedConfig("owner does not match storage key")
		}
		if k.ownerKind != storeOwnerKindApp && id != DefaultSlotID {
			return nil, invalidPersistedConfig("non-App configuration must be singular")
		}
		advanceRevisionFloor(r.revision)
		rr[id] = r
	}
	if e := rs.Err(); e != nil {
		return nil, e
	}
	return rr, nil
}

func (s *SQLiteStore) ReadRecord(ctx context.Context, account string, owner *v1.AIConfigOwner, rawSlotID string, list bool) (RecordSnapshot, error) {
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return RecordSnapshot{}, e
	}
	slotID, e := normalizeOwnerSlotID(k.ownerKind, rawSlotID)
	if e != nil {
		return RecordSnapshot{}, e
	}
	rr, e := readSQLRecords(ctx, s.backend.DB(), k, slotID, list)
	if e != nil {
		return RecordSnapshot{}, e
	}
	return rr.snapshot(slotID, list), nil
}

func (s *SQLiteStore) OverwriteSlot(ctx context.Context, account, rawSlotID, expected string, config *v1.AIConfig) (out RecordSnapshot, ok bool, err error) {
	k, slotID, rev, c, e := checkedSlotWrite(account, rawSlotID, expected, config)
	if e != nil {
		return out, false, e
	}
	err = s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		rr, e := readSQLRecords(ctx, tx, k, "", true)
		if e != nil {
			return e
		}
		beforeRev := uint64(0)
		if prev, exists := rr[slotID]; exists {
			beforeRev = prev.revision
		}
		out, ok, e = rr.overwriteSlot(k, slotID, rev, c)
		if e != nil || !ok {
			return e
		}
		updated := rr[slotID]
		if beforeRev == updated.revision {
			return nil
		}
		raw, e := proto.MarshalOptions{Deterministic: true}.Marshal(updated.config)
		if e != nil {
			return e
		}
		if beforeRev == 0 {
			_, e = tx.ExecContext(ctx, "INSERT INTO runtime_ai_config(account_namespace,owner_kind,owner_id,slot_id,revision,config_blob) VALUES(?,?,?,?,?,?)", account, k.ownerKind, k.ownerID, slotID, updated.revision, raw)
			return e
		}
		_, e = tx.ExecContext(ctx, "UPDATE runtime_ai_config SET revision=?, config_blob=? WHERE account_namespace=? AND owner_kind=? AND owner_id=? AND slot_id=?", updated.revision, raw, account, k.ownerKind, k.ownerID, slotID)
		return e
	})
	if err != nil {
		return RecordSnapshot{}, false, fmt.Errorf("overwrite AIConfig slot: %w", err)
	}
	return out, ok, nil
}

func (s *SQLiteStore) DeleteSlot(ctx context.Context, account string, owner *v1.AIConfigOwner, rawSlotID, expected string) (out RecordSnapshot, ok bool, err error) {
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return out, false, e
	}
	if k.ownerKind != storeOwnerKindApp || !ValidSlotID(rawSlotID) {
		return out, false, ErrRecordInvalid
	}
	rev, e := parseRevision(expected)
	if e != nil {
		return out, false, e
	}
	err = s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		rr, e := readSQLRecords(ctx, tx, k, rawSlotID, false)
		if e != nil {
			return e
		}
		out, ok, e = rr.deleteSlot(k, rawSlotID, rev)
		if e != nil || !ok {
			return e
		}
		_, e = tx.ExecContext(ctx, "DELETE FROM runtime_ai_config WHERE account_namespace=? AND owner_kind=? AND owner_id=? AND slot_id=?", account, k.ownerKind, k.ownerID, rawSlotID)
		return e
	})
	if err != nil {
		return RecordSnapshot{}, false, fmt.Errorf("delete AIConfig slot: %w", err)
	}
	return out, ok, nil
}

func (s *SQLiteStore) SeedMissingSlots(ctx context.Context, account string, owner *v1.AIConfigOwner, entries map[string]*v1.AIConfig) (seeded []string, existing []string, err error) {
	k, e := canonicalStoreKey(account, owner)
	if e != nil {
		return nil, nil, e
	}
	if k.ownerKind != storeOwnerKindApp {
		return nil, nil, ErrRecordInvalid
	}
	normalized, slotIDs, e := prepareSeedEntries(account, k, entries)
	if e != nil {
		return nil, nil, e
	}
	err = s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		rr, e := readSQLRecords(ctx, tx, k, "", true)
		if e != nil {
			return e
		}
		seeded = make([]string, 0, len(slotIDs))
		existing = make([]string, 0, len(slotIDs))
		newCount := 0
		for _, slotID := range slotIDs {
			if _, exists := rr[slotID]; exists {
				existing = append(existing, slotID)
			} else {
				newCount++
			}
		}
		if len(rr)+newCount > maxSlotsPerAppOwner {
			return ErrRecordInvalid
		}
		for _, slotID := range slotIDs {
			if _, exists := rr[slotID]; exists {
				continue
			}
			raw, e := proto.MarshalOptions{Deterministic: true}.Marshal(normalized[slotID])
			if e != nil {
				return e
			}
			if _, e = tx.ExecContext(ctx, "INSERT INTO runtime_ai_config(account_namespace,owner_kind,owner_id,slot_id,revision,config_blob) VALUES(?,?,?,?,?,?)", account, k.ownerKind, k.ownerID, slotID, nextInitialRevision(), raw); e != nil {
				return e
			}
			seeded = append(seeded, slotID)
		}
		return nil
	})
	if err != nil {
		return nil, nil, fmt.Errorf("seed AIConfig slots: %w", err)
	}
	return seeded, existing, nil
}

func getDefault(s RecordStore, ctx context.Context, account string, owner *v1.AIConfigOwner) (*v1.AIConfig, string, bool, error) {
	r, e := s.ReadRecord(ctx, account, owner, DefaultSlotID, false)
	return r.Config, r.Revision(), r.Record != nil, e
}

func putDefault(s RecordStore, ctx context.Context, account, expected string, c *v1.AIConfig) (*v1.AIConfig, string, bool, error) {
	r, ok, e := s.OverwriteSlot(ctx, account, DefaultSlotID, expected, c)
	return r.Config, r.Revision(), ok, e
}

func (s *MemoryStore) Get(ctx context.Context, a string, o *v1.AIConfigOwner) (*v1.AIConfig, string, bool, error) {
	return getDefault(s, ctx, a, o)
}

func (s *MemoryStore) Overwrite(ctx context.Context, a, r string, c *v1.AIConfig) (*v1.AIConfig, string, bool, error) {
	return putDefault(s, ctx, a, r, c)
}

func (s *SQLiteStore) Get(ctx context.Context, a string, o *v1.AIConfigOwner) (*v1.AIConfig, string, bool, error) {
	return getDefault(s, ctx, a, o)
}

func (s *SQLiteStore) Overwrite(ctx context.Context, a, r string, c *v1.AIConfig) (*v1.AIConfig, string, bool, error) {
	return putDefault(s, ctx, a, r, c)
}
