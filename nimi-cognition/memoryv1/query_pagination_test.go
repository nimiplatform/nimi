package memoryv1

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestListMemoriesPageUsesStableSeekAcrossEqualTimestamps(t *testing.T) {
	core := openTestCore(t, t.TempDir())
	ctx := context.Background()
	bank := ensureTestBank(t, core, "binding-page")
	for index, content := range []string{"I prefer cedar forests", "I prefer jasmine tea", "I prefer quiet mornings"} {
		rememberText(t, core, bank, uint64(index+1), content)
	}
	first, err := core.ListMemoriesPage(ctx, MemoryPageRequest{BankRef: bank.BankRef, Limit: 2})
	if err != nil || len(first.Items) != 2 || !first.HasMore {
		t.Fatalf("first page: page=%+v err=%v", first, err)
	}
	cursor := first.Items[len(first.Items)-1]
	second, err := core.ListMemoriesPage(ctx, MemoryPageRequest{
		BankRef: bank.BankRef, Limit: 2, AfterUpdatedAt: formatTime(cursor.UpdatedAt), AfterMemoryRef: cursor.MemoryRef,
	})
	if err != nil || len(second.Items) != 1 || second.HasMore {
		t.Fatalf("second page: page=%+v err=%v", second, err)
	}
	seen := map[string]struct{}{}
	for _, item := range append(first.Items, second.Items...) {
		if _, duplicate := seen[item.MemoryRef]; duplicate {
			t.Fatalf("seek pagination duplicated %q", item.MemoryRef)
		}
		seen[item.MemoryRef] = struct{}{}
	}
	if len(seen) != 3 {
		t.Fatalf("seek pagination returned %d unique memories, want 3", len(seen))
	}
}

func TestMemoryPagesOrderSameSecondAtNanosecondPrecision(t *testing.T) {
	base := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	now := base
	core, err := Open(t.TempDir(), WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := core.Close(); err != nil {
			t.Errorf("core.Close: %v", err)
		}
	}()
	ctx := t.Context()
	bank := ensureTestBank(t, core, "binding-nanoseconds")
	contents := []string{"I prefer cedar forests", "I prefer jasmine tea", "I prefer quiet mornings"}
	for i, offset := range []time.Duration{0, 100 * time.Millisecond, 100*time.Millisecond + time.Nanosecond} {
		now = base.Add(offset)
		rememberText(t, core, bank, uint64(i+1), contents[i])
	}
	request := MemoryPageRequest{BankRef: bank.BankRef, Limit: 1}
	for i, offset := range []time.Duration{100*time.Millisecond + time.Nanosecond, 100 * time.Millisecond, 0} {
		page, err := core.ListMemoriesPage(ctx, request)
		if err != nil || len(page.Items) != 1 || !page.Items[0].UpdatedAt.Equal(base.Add(offset)) || page.HasMore != (i < 2) {
			t.Fatalf("page %d: got %+v, error %v", i+1, page, err)
		}
		request.AfterUpdatedAt = formatTime(page.Items[0].UpdatedAt)
		request.AfterMemoryRef = page.Items[0].MemoryRef
	}
}

func TestFixedWidthMemoryDatesUseLifecycleIndex(t *testing.T) {
	core := openTestCore(t, t.TempDir())
	if got := formatTime(time.Unix(0, 0)); got != "1970-01-01T00:00:00.000000000Z" {
		t.Fatalf("timestamp = %q", got)
	}
	rows, err := core.db.QueryContext(t.Context(), `EXPLAIN QUERY PLAN SELECT memory_ref FROM memories WHERE bank_ref=? AND lifecycle=? AND updated_at>? ORDER BY updated_at`, "bank", "current", formatTime(time.Unix(0, 0)))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Errorf("rows.Close: %v", err)
		}
	}()
	var detail string
	for rows.Next() {
		var id, parent, unused int
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(detail, "memories_bank_lifecycle_idx") && strings.Contains(detail, "updated_at>") {
			return
		}
	}
	t.Fatalf("missing indexed timestamp range: %s", detail)
}
