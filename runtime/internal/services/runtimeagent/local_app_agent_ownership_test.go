package runtimeagent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

type localAppAgentPublicAvatarResolverFunc func(
	context.Context,
	string,
	accountservice.RealmSourceMaterializationSourceRefV3,
) (*string, error)

func (resolve localAppAgentPublicAvatarResolverFunc) ResolveRealmCharacterPublicAvatar(
	ctx context.Context,
	accountID string,
	sourceRef accountservice.RealmSourceMaterializationSourceRefV3,
) (*string, error) {
	return resolve(ctx, accountID, sourceRef)
}

func TestPersonalInventoryDoesNotWaitForPublicAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	svc := localAppAgentOwnershipAvatarService(snapshot)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc.sourceCognitionLifecycleCtx = ctx
	ready := make(chan string, 1)
	svc.personalPreinstall.notify = func(account string) { ready <- account }
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(ctx context.Context, _ string, _ accountservice.RealmSourceMaterializationSourceRefV3) (*string, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-release:
			url := "https://cdn.example.test/nimi-avatar.png"
			return &url, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}))
	first := make(chan bool, 1)
	go func() {
		for range 2 {
			items, err := svc.listOwnedLocalAgents(ctx, "acct-1", true)
			if err != nil || len(items) != 1 || items[0].AvatarURL != nil {
				first <- false
				return
			}
		}
		first <- true
	}()
	select {
	case ok := <-first:
		if !ok {
			t.Fatal("missing avatar hid the local partner")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("inventory waited for remote media")
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("expected avatar fetch")
	}
	close(release)
	select {
	case owner := <-ready:
		if owner != "acct-1" {
			t.Fatal(owner)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("missing inventory signal")
	}
	items, err := svc.listOwnedLocalAgents(ctx, "acct-1", true)
	if err != nil || len(items) != 1 || items[0].AvatarURL == nil || *items[0].AvatarURL != "https://cdn.example.test/nimi-avatar.png" || calls.Load() != 1 {
		t.Fatalf("avatar lookup not reused: %v %v %d", items, err, calls.Load())
	}
}

func TestLocalAppAgentOwnershipProjectsWorldPublicMediaOnlyAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	svc := &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:   snapshot.LocalAgentRef,
				DisplayName:     "宋濂",
				OwnerUserId:     "acct-1",
				LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
			}},
		},
		publicChatSourceSnapshotResolve: func(_ context.Context, localAgentRef string) (localAgentSourceSnapshotV2, bool, error) {
			return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
		},
	}
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		_ context.Context,
		accountID string,
		sourceRef accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		if accountID != "acct-1" || sourceRef.Kind != snapshot.Semantic.SourceRef.Kind ||
			sourceRef.ID != snapshot.Semantic.SourceRef.ID ||
			sourceRef.WorldID != snapshot.Semantic.SourceRef.WorldID ||
			sourceRef.SourceHash != snapshot.Semantic.SourceRef.SourceHash {
			t.Fatalf("public avatar source binding = account %q ref %+v", accountID, sourceRef)
		}
		avatarURL := "https://cdn.example.test/song-lian-avatar.png"
		return &avatarURL, nil
	}))
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil ||
		*inventory[0].AvatarURL != "https://cdn.example.test/song-lian-avatar.png" {
		t.Fatalf("WorldPublic media-only avatar projection = (%+v, %v)", inventory, err)
	}
}

func TestLocalAppAgentOwnershipAvatarFailureDoesNotBlockInventory(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	svc := &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:   snapshot.LocalAgentRef,
				DisplayName:     "宋濂",
				OwnerUserId:     "acct-1",
				LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
			}},
		},
		publicChatSourceSnapshotResolve: func(_ context.Context, localAgentRef string) (localAgentSourceSnapshotV2, bool, error) {
			return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
		},
	}
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		return nil, context.Canceled
	}))

	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 ||
		inventory[0].LocalAgentID != snapshot.LocalAgentRef ||
		inventory[0].DisplayName != "宋濂" ||
		inventory[0].AvatarURL != nil {
		t.Fatalf("inventory after nullable avatar failure = (%+v, %v)", inventory, err)
	}
}

func TestLocalAppAgentOwnershipCoalescesConcurrentPublicAvatarLookup(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	svc := localAppAgentOwnershipAvatarService(snapshot)
	started := make(chan struct{})
	release := make(chan struct{})
	var resolverCalls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		if resolverCalls.Add(1) == 1 {
			close(started)
		}
		<-release
		avatarURL := "https://cdn.example.test/song-lian-avatar.png"
		return &avatarURL, nil
	}))

	const callerCount = 16
	begin := make(chan struct{})
	results := make(chan []accountservice.LocalAgentOwnerProjection, callerCount)
	errs := make(chan error, callerCount)
	var ready sync.WaitGroup
	ready.Add(callerCount)
	for range callerCount {
		go func() {
			ready.Done()
			<-begin
			inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
			results <- inventory
			errs <- err
		}()
	}
	ready.Wait()
	close(begin)
	<-started
	time.Sleep(25 * time.Millisecond)
	close(release)

	for range callerCount {
		if err := <-errs; err != nil {
			t.Fatalf("concurrent inventory failed: %v", err)
		}
		inventory := <-results
		if len(inventory) != 1 || inventory[0].AvatarURL == nil ||
			*inventory[0].AvatarURL != "https://cdn.example.test/song-lian-avatar.png" {
			t.Fatalf("concurrent avatar projection = %+v", inventory)
		}
	}
	if got := resolverCalls.Load(); got != 1 {
		t.Fatalf("concurrent public avatar resolver calls = %d, want 1", got)
	}
}

func TestLocalAppAgentOwnershipReusesSuccessfulPublicAvatarLookup(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	var snapshotResolveCalls atomic.Int32
	svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		snapshotResolveCalls.Add(1)
		return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
	}, snapshot)
	var resolverCalls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		resolverCalls.Add(1)
		avatarURL := "https://cdn.example.test/song-lian-avatar.png"
		return &avatarURL, nil
	}))

	for attempt := 0; attempt < 2; attempt++ {
		inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
		if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil ||
			*inventory[0].AvatarURL != "https://cdn.example.test/song-lian-avatar.png" {
			t.Fatalf("inventory attempt %d = (%+v, %v)", attempt+1, inventory, err)
		}
	}
	if got := resolverCalls.Load(); got != 1 {
		t.Fatalf("reused public avatar resolver calls = %d, want 1", got)
	}
	if got := snapshotResolveCalls.Load(); got != 1 {
		t.Fatalf("reused source snapshot resolver calls = %d, want 1", got)
	}
}

func TestLocalAppAgentOwnershipTemporarilyCachesMissingPublicAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	var snapshotResolveCalls atomic.Int32
	svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		snapshotResolveCalls.Add(1)
		return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
	}, snapshot)
	var resolverCalls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		if resolverCalls.Add(1) == 1 {
			return nil, nil
		}
		avatarURL := "https://cdn.example.test/song-lian-late-avatar.png"
		return &avatarURL, nil
	}))

	synctest.Test(t, func(t *testing.T) {
		svc.sourceCognitionLifecycleCtx = t.Context()
		svc.personalPreinstall.notify = func(string) { t.Error("missing artwork triggered an inventory update") }
		first, err := svc.listOwnedLocalAgents(t.Context(), "acct-1", true)
		if err != nil || len(first) != 1 || first[0].AvatarURL != nil {
			t.Fatalf("initial missing public avatar inventory = (%+v, %v)", first, err)
		}
		synctest.Wait()
		time.Sleep(29 * time.Second)
		cached, err := svc.ListOwnedActiveLocalAgents(t.Context(), "acct-1")
		if err != nil || len(cached) != 1 || cached[0].AvatarURL != nil || resolverCalls.Load() != 1 {
			t.Fatalf("missing public avatar was refetched early: %+v, %v, calls %d", cached, err, resolverCalls.Load())
		}
		time.Sleep(time.Second)
		second, err := svc.ListOwnedActiveLocalAgents(t.Context(), "acct-1")
		if err != nil || len(second) != 1 || second[0].AvatarURL == nil ||
			*second[0].AvatarURL != "https://cdn.example.test/song-lian-late-avatar.png" {
			t.Fatalf("refreshed public avatar inventory = (%+v, %v)", second, err)
		}
	})
	if got := snapshotResolveCalls.Load(); got != 1 {
		t.Fatalf("cached source snapshot resolver calls = %d, want 1", got)
	}
	if got := resolverCalls.Load(); got != 2 {
		t.Fatalf("refreshed public avatar resolver calls = %d, want 2", got)
	}
}

func TestLocalAppAgentOwnershipMissingAvatarBoundToOwnerAndSource(t *testing.T) {
	for _, change := range []string{"owner", "source"} {
		t.Run(change, func(t *testing.T) {
			snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
			svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) {
				return snapshot, true, nil
			}, snapshot)
			calls := 0
			svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(context.Context, string, accountservice.RealmSourceMaterializationSourceRefV3) (*string, error) {
				calls++
				if calls == 1 {
					return nil, nil
				}
				url := "https://cdn.example.test/new-avatar.png"
				return &url, nil
			}))
			first, err := svc.ListOwnedActiveLocalAgents(t.Context(), "acct-1")
			if err != nil || len(first) != 1 || first[0].AvatarURL != nil || calls != 1 {
				t.Fatalf("initial inventory = %+v, %v, calls %d", first, err, calls)
			}
			agent := svc.agents[snapshot.LocalAgentRef].Agent
			if change == "owner" {
				agent.OwnerUserId = "acct-2"
			} else {
				snapshot.Semantic.SourceRef.SourceHash = strings.Repeat("b", 64)
				agent.SourceContextStatus = localAgentSourceContextStatusV2(snapshot)
			}
			second, err := svc.ListOwnedActiveLocalAgents(t.Context(), agent.OwnerUserId)
			if err != nil || len(second) != 1 || second[0].AvatarURL == nil || calls != 2 {
				t.Fatalf("missing avatar crossed %s change: %+v, %v, calls %d", change, second, err, calls)
			}
		})
	}
}

func TestLocalAppAgentOwnershipDoesNotCachePublicAvatarFailure(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	svc := localAppAgentOwnershipAvatarService(snapshot)
	var resolverCalls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		switch resolverCalls.Add(1) {
		case 1:
			return nil, errors.New("Realm avatar lookup unavailable")
		case 2:
			return nil, context.DeadlineExceeded
		}
		avatarURL := "https://cdn.example.test/song-lian-avatar.png"
		return &avatarURL, nil
	}))

	for attempt := range 2 {
		items, err := svc.ListOwnedActiveLocalAgents(t.Context(), "acct-1")
		if err != nil || len(items) != 1 || items[0].AvatarURL != nil {
			t.Fatalf("inventory after lookup failure %d = (%+v, %v)", attempt+1, items, err)
		}
	}
	second, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(second) != 1 || second[0].AvatarURL == nil ||
		*second[0].AvatarURL != "https://cdn.example.test/song-lian-avatar.png" {
		t.Fatalf("inventory after retry = (%+v, %v)", second, err)
	}
	if got := resolverCalls.Load(); got != 3 {
		t.Fatalf("failed public avatar resolver calls = %d, want 3", got)
	}
}

func TestLocalAppAgentOwnershipSourceHashChangeRefetchesPublicAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipMediaOnlySnapshot(t)
	currentSnapshot := snapshot
	svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		return currentSnapshot, localAgentRef == currentSnapshot.LocalAgentRef, nil
	}, snapshot)
	var resolverCalls atomic.Int32
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		_ context.Context,
		_ string,
		sourceRef accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		resolverCalls.Add(1)
		avatarURL := "https://cdn.example.test/avatar-" + sourceRef.SourceHash[:8] + ".png"
		return &avatarURL, nil
	}))

	first, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(first) != 1 || first[0].AvatarURL == nil {
		t.Fatalf("first source-hash avatar = (%+v, %v)", first, err)
	}
	currentSnapshot.Semantic.SourceRef.SourceHash = strings.Repeat("b", 64)
	svc.mu.Lock()
	svc.agents[snapshot.LocalAgentRef].Agent.SourceContextStatus = localAgentSourceContextStatusV2(currentSnapshot)
	svc.mu.Unlock()
	second, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(second) != 1 || second[0].AvatarURL == nil {
		t.Fatalf("changed source-hash avatar = (%+v, %v)", second, err)
	}
	if *first[0].AvatarURL == *second[0].AvatarURL {
		t.Fatalf("source-hash change reused stale avatar %q", *second[0].AvatarURL)
	}
	if got := resolverCalls.Load(); got != 2 {
		t.Fatalf("source-hash public avatar resolver calls = %d, want 2", got)
	}
}

func TestLocalAppAgentOwnershipPrunesRemovedAgentSourceProjectionCache(t *testing.T) {
	snapshot := localAppAgentOwnershipAvatarSnapshot(t, "https://assets.example.test/avatars/pruned.png")
	svc := localAppAgentOwnershipAvatarService(snapshot)

	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil {
		t.Fatalf("initial cached avatar inventory = (%+v, %v)", inventory, err)
	}
	svc.localAppAgentDisplayAvatarCacheMu.Lock()
	cachedBeforeDelete := len(svc.localAppAgentDisplayAvatarCache)
	svc.localAppAgentDisplayAvatarCacheMu.Unlock()
	if cachedBeforeDelete != 1 {
		t.Fatalf("source projection cache entries before delete = %d, want 1", cachedBeforeDelete)
	}

	svc.mu.Lock()
	delete(svc.agents, snapshot.LocalAgentRef)
	svc.mu.Unlock()
	inventory, err = svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 0 {
		t.Fatalf("inventory after Agent delete = (%+v, %v)", inventory, err)
	}
	svc.localAppAgentDisplayAvatarCacheMu.Lock()
	cachedAfterDelete := len(svc.localAppAgentDisplayAvatarCache)
	svc.localAppAgentDisplayAvatarCacheMu.Unlock()
	if cachedAfterDelete != 0 {
		t.Fatalf("source projection cache entries after delete = %d, want 0", cachedAfterDelete)
	}
}

func TestLocalAppAgentOwnershipDoesNotPublishLateOldSourceProjection(t *testing.T) {
	oldSnapshot := localAppAgentOwnershipAvatarSnapshot(t, "https://assets.example.test/avatars/old.png")
	newSnapshot := localAppAgentOwnershipAvatarSnapshot(t, "https://assets.example.test/avatars/new.png")
	newSourceHash := strings.Repeat("b", 64)
	newSnapshot.Semantic.SourceRef.SourceHash = newSourceHash
	oldLookupStarted := make(chan struct{})
	releaseOldLookup := make(chan struct{})
	var lookupCalls atomic.Int32
	svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		if lookupCalls.Add(1) == 1 {
			close(oldLookupStarted)
			<-releaseOldLookup
			return oldSnapshot, localAgentRef == oldSnapshot.LocalAgentRef, nil
		}
		return newSnapshot, localAgentRef == newSnapshot.LocalAgentRef, nil
	}, oldSnapshot)

	firstDone := make(chan error, 1)
	go func() {
		inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
		if err == nil && (len(inventory) != 1 || inventory[0].AvatarURL == nil ||
			*inventory[0].AvatarURL != "https://assets.example.test/avatars/old.png") {
			err = fmt.Errorf("old source inventory = %+v", inventory)
		}
		firstDone <- err
	}()
	<-oldLookupStarted

	svc.mu.Lock()
	svc.agents[oldSnapshot.LocalAgentRef].Agent.SourceContextStatus = localAgentSourceContextStatusV2(newSnapshot)
	svc.mu.Unlock()
	current, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(current) != 1 || current[0].AvatarURL == nil ||
		*current[0].AvatarURL != "https://assets.example.test/avatars/new.png" {
		t.Fatalf("new source inventory = (%+v, %v)", current, err)
	}
	close(releaseOldLookup)
	if err := <-firstDone; err != nil {
		t.Fatal(err)
	}

	svc.localAppAgentDisplayAvatarCacheMu.Lock()
	defer svc.localAppAgentDisplayAvatarCacheMu.Unlock()
	if len(svc.localAppAgentDisplayAvatarCache) != 1 {
		t.Fatalf("source projection cache after late old lookup = %+v", svc.localAppAgentDisplayAvatarCache)
	}
	currentKey := localAppAgentAvatarCacheKey{
		accountID:     "acct-1",
		localAgentRef: oldSnapshot.LocalAgentRef,
		sourceHash:    newSourceHash,
	}
	if cached, ok := svc.localAppAgentDisplayAvatarCache[currentKey]; !ok ||
		!cached.hasURL || cached.avatarURL != "https://assets.example.test/avatars/new.png" {
		t.Fatalf("current source projection cache = (%+v, %v)", cached, ok)
	}
}

func TestLocalAppAgentOwnershipDoesNotRepublishProjectionAfterAgentDelete(t *testing.T) {
	snapshot := localAppAgentOwnershipAvatarSnapshot(t, "https://assets.example.test/avatars/deleted.png")
	lookupStarted := make(chan struct{})
	releaseLookup := make(chan struct{})
	svc := localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		close(lookupStarted)
		<-releaseLookup
		return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
	}, snapshot)

	firstDone := make(chan error, 1)
	go func() {
		_, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
		firstDone <- err
	}()
	<-lookupStarted

	svc.mu.Lock()
	delete(svc.agents, snapshot.LocalAgentRef)
	svc.mu.Unlock()
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 0 {
		t.Fatalf("inventory during deleted Agent lookup = (%+v, %v)", inventory, err)
	}
	close(releaseLookup)
	if err := <-firstDone; err != nil {
		t.Fatal(err)
	}

	svc.localAppAgentDisplayAvatarCacheMu.Lock()
	defer svc.localAppAgentDisplayAvatarCacheMu.Unlock()
	if len(svc.localAppAgentDisplayAvatarCache) != 0 {
		t.Fatalf("deleted Agent source projection was republished: %+v", svc.localAppAgentDisplayAvatarCache)
	}
}

func TestLocalAppAgentOwnershipFallsBackToAdmittedCanonicalExternalAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipAvatarSnapshot(t, "https://assets.example.test/avatars/mira.png")
	svc := &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:   snapshot.LocalAgentRef,
				DisplayName:     "Mira Vale",
				OwnerUserId:     "acct-1",
				LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
			}},
		},
		publicChatSourceSnapshotResolve: func(_ context.Context, localAgentRef string) (localAgentSourceSnapshotV2, bool, error) {
			return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
		},
	}
	resolverCalls := 0
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		resolverCalls++
		return nil, nil
	}))
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil ||
		*inventory[0].AvatarURL != "https://assets.example.test/avatars/mira.png" {
		t.Fatalf("canonical external avatar fallback = (%+v, %v)", inventory, err)
	}
	if resolverCalls != 0 {
		t.Fatalf("Snapshot external avatar called WorldPublic resolver %d times, want 0", resolverCalls)
	}
}

func TestLocalAppAgentOwnershipProjectsPersonaResourceAvatar(t *testing.T) {
	snapshot := localAppAgentOwnershipPersonaAvatarSnapshot(t, "https://assets.example.test/unused.png")
	profile := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	profile["presentation"].(map[string]any)["avatarResourceRef"] = "persona-avatar-resource"
	assets := profile["assets"].(map[string]any)
	delete(assets, "externalRefs")
	assets["resourceRefs"] = []any{map[string]any{"refId": "persona-avatar-resource", "kind": "avatar", "purpose": "avatar"}}
	var err error
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(profile)
	if err != nil {
		t.Fatal(err)
	}
	svc := localAppAgentOwnershipAvatarService(snapshot)
	calls := 0
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(_ context.Context, accountID string, ref accountservice.RealmSourceMaterializationSourceRefV3) (*string, error) {
		calls++
		expected := snapshot.Semantic.SourceRef
		if accountID != "acct-1" || ref.Kind != "personaCharacter" || ref.ID != expected.ID || ref.WorldID != expected.WorldID || ref.OwnerAccountID != expected.OwnerAccountID || ref.SourceHash != expected.SourceHash {
			t.Fatalf("persona avatar identity changed: account %q ref %+v", accountID, ref)
		}
		uri := "https://assets.example.test/persona-resource.png"
		return &uri, nil
	}))
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil || *inventory[0].AvatarURL != "https://assets.example.test/persona-resource.png" {
		t.Fatalf("persona resource avatar projection = (%+v, %v)", inventory, err)
	}
	if calls != 1 {
		t.Fatalf("public resolver calls = %d, want 1", calls)
	}
}

func TestLocalAppAgentOwnershipPersonaCharacterSkipsWorldPublicResolver(t *testing.T) {
	snapshot := localAppAgentOwnershipPersonaAvatarSnapshot(
		t,
		"https://assets.example.test/avatars/persona-witness.png",
	)
	svc := &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:   snapshot.LocalAgentRef,
				DisplayName:     "Realm Database Persona Witness",
				OwnerUserId:     "acct-1",
				LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
			}},
		},
		publicChatSourceSnapshotResolve: func(_ context.Context, localAgentRef string) (localAgentSourceSnapshotV2, bool, error) {
			return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
		},
	}
	resolverCalls := 0
	svc.SetRealmCharacterPublicAvatarResolver(localAppAgentPublicAvatarResolverFunc(func(
		context.Context,
		string,
		accountservice.RealmSourceMaterializationSourceRefV3,
	) (*string, error) {
		resolverCalls++
		return nil, context.Canceled
	}))

	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil || len(inventory) != 1 || inventory[0].AvatarURL == nil ||
		*inventory[0].AvatarURL != "https://assets.example.test/avatars/persona-witness.png" {
		t.Fatalf("personaCharacter inventory projection = (%+v, %v)", inventory, err)
	}
	if resolverCalls != 0 {
		t.Fatalf("personaCharacter WorldPublic resolver calls = %d, want 0", resolverCalls)
	}
}

func localAppAgentOwnershipMediaOnlySnapshot(t *testing.T) localAgentSourceSnapshotV2 {
	t.Helper()
	verified := verifiedRealmSourceMaterializationVectorV3(t, "world-character")
	snapshot, err := finalizeLocalAgentSourceSnapshotV2(
		verified,
		realmSourceMaterializationProductTestLocalAgentRef("media-only-avatar-projection"),
	)
	if err != nil {
		t.Fatal(err)
	}
	profileValue := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	presentation := profileValue["presentation"].(map[string]any)
	delete(presentation, "avatarResourceRef")
	profileValue["assets"].(map[string]any)["externalRefs"] = []any{}
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(profileValue)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func localAppAgentOwnershipAvatarService(snapshot localAgentSourceSnapshotV2) *Service {
	return localAppAgentOwnershipAvatarServiceWithSnapshotResolver(func(
		_ context.Context,
		localAgentRef string,
	) (localAgentSourceSnapshotV2, bool, error) {
		return snapshot, localAgentRef == snapshot.LocalAgentRef, nil
	}, snapshot)
}

func localAppAgentOwnershipAvatarServiceWithSnapshotResolver(
	resolve func(context.Context, string) (localAgentSourceSnapshotV2, bool, error),
	snapshot localAgentSourceSnapshotV2,
) *Service {
	return &Service{
		agents: map[string]*agentEntry{
			snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
				LocalAgentRef:       snapshot.LocalAgentRef,
				DisplayName:         "宋濂",
				OwnerUserId:         "acct-1",
				LifecycleStatus:     runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
				SourceContextStatus: localAgentSourceContextStatusV2(snapshot),
			}},
		},
		publicChatSourceSnapshotResolve: resolve,
	}
}

func localAppAgentOwnershipPersonaAvatarSnapshot(t *testing.T, avatarURL string) localAgentSourceSnapshotV2 {
	t.Helper()
	verified := verifiedRealmSourceMaterializationVectorV3(t, "persona-character")
	snapshot, err := finalizeLocalAgentSourceSnapshotV2(
		verified,
		realmSourceMaterializationProductTestLocalAgentRef("persona-avatar-projection"),
	)
	if err != nil {
		t.Fatal(err)
	}
	profileValue := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	presentation := profileValue["presentation"].(map[string]any)
	presentation["avatarResourceRef"] = "external-avatar-persona"
	assets := profileValue["assets"].(map[string]any)
	assets["externalRefs"] = []any{map[string]any{
		"refId": "external-avatar-persona",
		"kind":  "image",
		"uri":   avatarURL,
	}}
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(profileValue)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func localAppAgentOwnershipAvatarSnapshot(t *testing.T, avatarURL string) localAgentSourceSnapshotV2 {
	t.Helper()
	verified := verifiedRealmSourceMaterializationVectorV3(t, "world-character")
	snapshot, err := finalizeLocalAgentSourceSnapshotV2(
		verified,
		realmSourceMaterializationProductTestLocalAgentRef("avatar-projection"),
	)
	if err != nil {
		t.Fatal(err)
	}
	profileValue := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	presentation := profileValue["presentation"].(map[string]any)
	presentation["avatarResourceRef"] = "external-avatar-mira"
	assets := profileValue["assets"].(map[string]any)
	assets["externalRefs"] = []any{map[string]any{
		"refId": "external-avatar-mira",
		"kind":  "image",
		"uri":   avatarURL,
	}}
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(profileValue)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func TestLocalAppAgentOwnershipRequiresCurrentOwnerAndActiveLifecycle(t *testing.T) {
	svc := &Service{agents: map[string]*agentEntry{
		"agent-active-zeta": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-zeta", DisplayName: "Zeta Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-active-alpha-b": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-alpha-b", DisplayName: "Alpha Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-active-alpha-a": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-active-alpha-a", DisplayName: "Alpha Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-other-owner": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-other-owner", DisplayName: "Other Owner", OwnerUserId: "acct-2",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
		"agent-suspended": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: "agent-suspended", DisplayName: "Suspended Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED,
		}},
	}}
	owned, err := svc.OwnsActiveLocalAgent(context.Background(), "acct-1", "agent-active-zeta")
	if err != nil || !owned {
		t.Fatalf("active ownership = (%v, %v)", owned, err)
	}
	inventory, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1")
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]string{
		{"agent-active-alpha-a", "Alpha Agent"},
		{"agent-active-alpha-b", "Alpha Agent"},
		{"agent-active-zeta", "Zeta Agent"},
	}
	if len(inventory) != len(want) {
		t.Fatalf("active owned inventory = %+v", inventory)
	}
	for index, expected := range want {
		if inventory[index].LocalAgentID != expected[0] || inventory[index].DisplayName != expected[1] {
			t.Fatalf("active owned inventory[%d] = %+v, want id=%q name=%q", index, inventory[index], expected[0], expected[1])
		}
	}
	for _, input := range [][2]string{{"acct-2", "agent-active-zeta"}, {"acct-1", "agent-suspended"}, {"acct-1", "agent-missing"}} {
		owned, err := svc.OwnsActiveLocalAgent(context.Background(), input[0], input[1])
		if err != nil || owned {
			t.Fatalf("ownership(%q, %q) = (%v, %v)", input[0], input[1], owned, err)
		}
	}
}

func TestLocalAppAgentAccountProjectionRejectsNonCanonicalIdentity(t *testing.T) {
	svc := &Service{agents: map[string]*agentEntry{
		"agent-invalid": {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: " agent-invalid", DisplayName: "Invalid Agent", OwnerUserId: "acct-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		}},
	}}
	if _, err := svc.ListOwnedActiveLocalAgents(context.Background(), "acct-1"); err == nil {
		t.Fatal("non-canonical Agent identity entered the account projection")
	}
}
