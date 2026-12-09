package connector

import (
	"context"
	"sort"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

func TestCreateConnector(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: "https://api.openai.com/v1",
		Label:    "Test OpenAI",
		ApiKey:   "sk-test",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	if resp.Connector.Provider != "openai" {
		t.Errorf("expected provider openai, got %s", resp.Connector.Provider)
	}
	if resp.Connector.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED {
		t.Errorf("expected REMOTE_MANAGED kind")
	}
	if !resp.Connector.HasCredential {
		t.Error("expected has_credential=true")
	}
}
func TestCreateConnectorMissingAPIKey(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
	})
	if err == nil {
		t.Fatal("expected error for missing api_key")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Errorf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestCreateConnectorRejectsUnknownOAuthProfile(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider:            "openai_compatible",
		Endpoint:            "https://example.com/v1",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
		ProviderAuthProfile: "unknown_oauth",
		CredentialJson:      `{"access_token":"token-1"}`,
	})
	if err == nil {
		t.Fatal("expected invalid connector error for unknown oauth profile")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestCreateConnectorRejectsIncompatibleOAuthProfile(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider:            "openai_compatible",
		Endpoint:            "https://example.com/v1",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
		ProviderAuthProfile: "openai_chatgpt_plan",
		CredentialJson:      `{"access_token":"token-1"}`,
	})
	if err == nil {
		t.Fatal("expected invalid connector error for incompatible oauth profile")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestRetiredAnthropicOAuthRejectedAtCreationAndUse(t *testing.T) {
	svc := newTestService(t)
	req := &runtimev1.CreateConnectorRequest{
		Provider: "anthropic", AuthKind: runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
		ProviderAuthProfile: "anthropic", CredentialJson: `{"access_token":"fixture"}`,
	}
	if _, err := svc.CreateConnector(userContext("owner"), req); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("retired profile creation: %v", err)
	}
	stored := ConnectorRecord{Provider: req.Provider, AuthKind: req.AuthKind, ProviderAuthProfile: req.ProviderAuthProfile}
	if resolved, err := ResolveCredential(stored, req.CredentialJson); status.Code(err) != codes.FailedPrecondition || resolved.APIKey != "" {
		t.Fatalf("retired stored profile yielded a usable credential: %v", err)
	}
}

func TestCreateConnectorAnonymousOAuthManagedRequiresAuth(t *testing.T) {
	svc := newTestService(t)
	_, err := svc.CreateConnector(context.Background(), &runtimev1.CreateConnectorRequest{
		Provider:            "openai_compatible",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
		ProviderAuthProfile: "qwen_oauth",
		CredentialJson:      `{"access_token":"token-1"}`,
	})
	if err == nil {
		t.Fatal("expected unauthenticated error for anonymous oauth-managed connector create")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.Unauthenticated {
		t.Fatalf("expected Unauthenticated, got %v", st.Code())
	}
}
func TestCreateConnectorDefaultEndpoint(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		ApiKey:   "test-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	if resp.Connector.Endpoint != "https://generativelanguage.googleapis.com/v1beta/openai" {
		t.Errorf("expected default gemini endpoint, got %s", resp.Connector.Endpoint)
	}
}
func TestCreateConnectorReturnsFreshRecordWhenProviderRepeats(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	first, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Label:    "First",
		ApiKey:   "key-1",
	})
	if err != nil {
		t.Fatalf("first CreateConnector: %v", err)
	}
	second, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Label:    "Second",
		ApiKey:   "key-2",
	})
	if err != nil {
		t.Fatalf("second CreateConnector: %v", err)
	}
	if first.GetConnector().GetConnectorId() == second.GetConnector().GetConnectorId() {
		t.Fatalf("expected distinct connector ids for repeated provider creates")
	}
	if second.GetConnector().GetLabel() != "Second" {
		t.Fatalf("expected second connector label to match created record, got %q", second.GetConnector().GetLabel())
	}
}
func TestCreateConnectorLimit(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	// Create 128 connectors
	for i := 0; i < maxConnectorsPerUser; i++ {
		_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "openai",
			ApiKey:   "key",
		})
		if err != nil {
			t.Fatalf("CreateConnector %d: %v", i, err)
		}
	}
	// 129th should fail
	_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	if err == nil {
		t.Fatal("expected limit exceeded error")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.ResourceExhausted {
		t.Errorf("expected ResourceExhausted, got %v", st.Code())
	}
}
func TestGetConnectorNotFound(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	_, err := svc.GetConnector(ctx, &runtimev1.GetConnectorRequest{
		ConnectorId: "nonexistent",
	})
	if err == nil {
		t.Fatal("expected not found")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.NotFound {
		t.Errorf("expected NotFound, got %v", st.Code())
	}
}
func TestGetConnectorOwnerMismatch(t *testing.T) {
	// K-AUTH-002: owner mismatch must be hidden as NOT_FOUND.
	svc := newTestService(t)
	user1Ctx := userContext("user-1")
	user2Ctx := userContext("user-2")
	resp, _ := svc.CreateConnector(user1Ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.Connector.ConnectorId
	// Different owner should see NOT_FOUND (information hiding)
	_, err := svc.GetConnector(user2Ctx, &runtimev1.GetConnectorRequest{
		ConnectorId: connID,
	})
	if err == nil {
		t.Fatal("expected not found for owner mismatch")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.NotFound {
		t.Errorf("expected NotFound, got %v", st.Code())
	}
}
func TestListConnectorsAnonymousDoesNotSeeUserRemoteOrRetiredLocal(t *testing.T) {
	// K-RTARGET-006: local connectors are retired; anonymous callers must not
	// receive user-owned remote connectors or legacy local connector facades.
	svc := newTestService(t)
	if _, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	}); err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	resp, err := svc.ListConnectors(context.Background(), &runtimev1.ListConnectorsRequest{})
	if err != nil {
		t.Fatalf("ListConnectors: %v", err)
	}
	if len(resp.GetConnectors()) != 0 {
		t.Fatalf("expected no connectors for anonymous caller, got %d", len(resp.GetConnectors()))
	}
}

func TestListConnectorsUnknownKindFilterFailsClosed(t *testing.T) {
	svc := newTestService(t)
	_, err := svc.ListConnectors(userContext("user-1"), &runtimev1.ListConnectorsRequest{
		KindFilter: runtimev1.ConnectorKind(99),
	})
	if err == nil {
		t.Fatal("expected unknown kind filter to fail closed")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_INVALID.String() {
		t.Fatalf("expected AI_CONNECTOR_INVALID, got %s", st.Message())
	}
}

func TestConnectorOwnerTypeMapping(t *testing.T) {
	// K-AUTH-003/K-RTARGET-006: authenticated REMOTE_MANAGED maps to REALM_USER;
	// anonymous machine-global API-key connectors map to SYSTEM and local connectors are retired.
	svc := newTestService(t)
	created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	if created.GetConnector().GetKind() != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED {
		t.Fatalf("expected remote managed connector, got %v", created.GetConnector().GetKind())
	}
	if created.GetConnector().GetOwnerType() != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER {
		t.Fatalf("expected remote connector owner type REALM_USER, got %v", created.GetConnector().GetOwnerType())
	}
	anonymousCreated, err := svc.CreateConnector(context.Background(), &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		ApiKey:   "machine-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector anonymous: %v", err)
	}
	if anonymousCreated.GetConnector().GetOwnerType() != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM {
		t.Fatalf("expected anonymous remote connector owner type SYSTEM, got %v", anonymousCreated.GetConnector().GetOwnerType())
	}
	if anonymousCreated.GetConnector().GetOwnerId() != "machine" {
		t.Fatalf("expected anonymous remote connector owner_id=machine, got %q", anonymousCreated.GetConnector().GetOwnerId())
	}
}
func TestListConnectorsFiltering(t *testing.T) {
	svc := newTestService(t)
	user1Ctx := userContext("user-1")
	user2Ctx := userContext("user-2")
	// Create remote connectors for different users
	if _, err := svc.CreateConnector(user1Ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	}); err != nil {
		t.Fatalf("CreateConnector user-1: %v", err)
	}
	if _, err := svc.CreateConnector(user2Ctx, &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		ApiKey:   "key",
	}); err != nil {
		t.Fatalf("CreateConnector user-2: %v", err)
	}
	// List for user-1: should see only their remote connector; retired local
	// connector facades are not active ConnectorService records.
	resp, err := svc.ListConnectors(user1Ctx, &runtimev1.ListConnectorsRequest{})
	if err != nil {
		t.Fatalf("ListConnectors: %v", err)
	}
	remoteCount := 0
	for _, c := range resp.Connectors {
		if c.Kind == runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED {
			remoteCount++
		}
	}
	if remoteCount != 1 {
		t.Errorf("expected 1 remote connector for user-1, got %d", remoteCount)
	}
}
func TestUpdateConnector(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
		Label:    "Old",
	})
	connID := resp.Connector.ConnectorId
	updated, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connID,
		Label:       proto.String("New"),
		UpdateMask:  &fieldmaskpb.FieldMask{Paths: []string{"label"}},
	})
	if err != nil {
		t.Fatalf("UpdateConnector: %v", err)
	}
	if updated.Connector.Label != "New" {
		t.Errorf("expected label 'New', got %q", updated.Connector.Label)
	}
}
func TestConnectorManagementRequiresAuth(t *testing.T) {
	// K-AUTH-004: user-owned connectors still require auth; machine-global API-key connectors remain manageable without JWT.
	svc := newTestService(t)
	createdAnonymous, err := svc.CreateConnector(context.Background(), &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	if err != nil {
		t.Fatalf("expected anonymous create to succeed, got %v", err)
	}
	if createdAnonymous.GetConnector().GetOwnerId() != "machine" {
		t.Fatalf("expected anonymous create to produce owner_id=machine, got %q", createdAnonymous.GetConnector().GetOwnerId())
	}
	_, err = svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId: createdAnonymous.GetConnector().GetConnectorId(),
		Label:       proto.String("machine-global"),
	})
	if err != nil {
		t.Fatalf("expected anonymous update of machine-global connector to succeed, got %v", err)
	}
	_, err = svc.DeleteConnector(context.Background(), &runtimev1.DeleteConnectorRequest{
		ConnectorId: createdAnonymous.GetConnector().GetConnectorId(),
	})
	if err != nil {
		t.Fatalf("expected anonymous delete of machine-global connector to succeed, got %v", err)
	}
	created, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	_, err = svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId: connectorID,
		Label:       proto.String("renamed"),
	})
	if err == nil {
		t.Fatal("expected unauthenticated update to fail")
	}
	if st, _ := status.FromError(err); st.Code() != codes.Unauthenticated {
		t.Fatalf("expected update unauthenticated, got %v", st.Code())
	}
	_, err = svc.DeleteConnector(context.Background(), &runtimev1.DeleteConnectorRequest{
		ConnectorId: connectorID,
	})
	if err == nil {
		t.Fatal("expected unauthenticated delete to fail")
	}
	if st, _ := status.FromError(err); st.Code() != codes.Unauthenticated {
		t.Fatalf("expected delete unauthenticated, got %v", st.Code())
	}
}
func TestNonUserOwnedOAuthManagedConnectorsFailClosed(t *testing.T) {
	svc := newTestService(t)
	payload := `{"access_token":"token-1"}`
	if _, err := svc.store.Create(ConnectorRecord{
		ConnectorID:         "machine-oauth",
		Kind:                runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:           runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:             "machine",
		Provider:            "openai_compatible",
		ProviderAuthProfile: "qwen_oauth",
		Endpoint:            "https://api.anthropic.com",
		Status:              runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED,
	}, payload); err != nil {
		t.Fatalf("create invalid oauth-managed connector: %v", err)
	}
	if _, err := svc.GetConnector(context.Background(), &runtimev1.GetConnectorRequest{
		ConnectorId: "machine-oauth",
	}); err == nil {
		t.Fatal("expected invalid oauth-managed connector to be hidden from GetConnector")
	} else if st, _ := status.FromError(err); st.Code() != codes.NotFound {
		t.Fatalf("expected GetConnector NotFound, got %v", st.Code())
	}
	listResp, err := svc.ListConnectors(context.Background(), &runtimev1.ListConnectorsRequest{})
	if err != nil {
		t.Fatalf("ListConnectors: %v", err)
	}
	for _, item := range listResp.GetConnectors() {
		if item.GetConnectorId() == "machine-oauth" {
			t.Fatal("expected invalid oauth-managed connector to be hidden from ListConnectors")
		}
	}
	if _, err := svc.TestConnector(context.Background(), &runtimev1.TestConnectorRequest{
		ConnectorId: "machine-oauth",
	}); err == nil {
		t.Fatal("expected TestConnector to hide invalid oauth-managed connector")
	} else if st, _ := status.FromError(err); st.Code() != codes.NotFound {
		t.Fatalf("expected TestConnector NotFound, got %v", st.Code())
	}
	if _, err := svc.ListConnectorModels(context.Background(), &runtimev1.ListConnectorModelsRequest{
		ConnectorId: "machine-oauth",
	}); err == nil {
		t.Fatal("expected ListConnectorModels to hide invalid oauth-managed connector")
	} else if st, _ := status.FromError(err); st.Code() != codes.NotFound {
		t.Fatalf("expected ListConnectorModels NotFound, got %v", st.Code())
	}
	if _, err := svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId: "machine-oauth",
		Label:       proto.String("renamed"),
	}); err == nil {
		t.Fatal("expected UpdateConnector to hide invalid oauth-managed connector")
	} else if st, _ := status.FromError(err); st.Code() != codes.NotFound {
		t.Fatalf("expected UpdateConnector NotFound, got %v", st.Code())
	}
	if _, err := svc.DeleteConnector(context.Background(), &runtimev1.DeleteConnectorRequest{
		ConnectorId: "machine-oauth",
	}); err == nil {
		t.Fatal("expected DeleteConnector to hide invalid oauth-managed connector")
	} else if st, _ := status.FromError(err); st.Code() != codes.NotFound {
		t.Fatalf("expected DeleteConnector NotFound, got %v", st.Code())
	}
}
func TestUpdateConnectorRejectsOAuthManagedTransitionForMachineOwner(t *testing.T) {
	svc := newTestService(t)
	if _, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "machine-apikey",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "machine",
		Provider:    "openai_compatible",
		Endpoint:    "https://api.anthropic.com",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		AuthKind:    runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
	}, "machine-key"); err != nil {
		t.Fatalf("create machine connector: %v", err)
	}

	_, err := svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId:         "machine-apikey",
		AuthKind:            runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED.Enum(),
		ProviderAuthProfile: proto.String("qwen_oauth"),
		CredentialJson:      proto.String(`{"access_token":"token-1"}`),
	})
	if err == nil {
		t.Fatal("expected machine-owned connector to reject OAUTH_MANAGED transition")
	}
	if st, _ := status.FromError(err); st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}

	getResp, err := svc.GetConnector(context.Background(), &runtimev1.GetConnectorRequest{
		ConnectorId: "machine-apikey",
	})
	if err != nil {
		t.Fatalf("GetConnector after rejected transition: %v", err)
	}
	if got := getResp.GetConnector().GetAuthKind(); got != runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY {
		t.Fatalf("auth_kind mutated despite rejection: %v", got)
	}
	if _, err := svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId: "machine-apikey",
		Label:       proto.String("renamed"),
	}); err != nil {
		t.Fatalf("UpdateConnector label after rejected transition: %v", err)
	}
	if _, err := svc.DeleteConnector(context.Background(), &runtimev1.DeleteConnectorRequest{
		ConnectorId: "machine-apikey",
	}); err != nil {
		t.Fatalf("DeleteConnector after rejected transition: %v", err)
	}
}
func TestAuthenticatedCallerSeesMachineGlobalAndOwnedConnectors(t *testing.T) {
	svc := newTestService(t)
	if _, err := svc.CreateConnector(context.Background(), &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "machine-key",
	}); err != nil {
		t.Fatalf("CreateConnector anonymous: %v", err)
	}
	if _, err := svc.CreateConnector(userContext("user-1"), &runtimev1.CreateConnectorRequest{
		Provider: "gemini",
		ApiKey:   "user-key",
	}); err != nil {
		t.Fatalf("CreateConnector user-1: %v", err)
	}
	if _, err := svc.CreateConnector(userContext("user-2"), &runtimev1.CreateConnectorRequest{
		Provider: "deepseek",
		ApiKey:   "other-user-key",
	}); err != nil {
		t.Fatalf("CreateConnector user-2: %v", err)
	}
	resp, err := svc.ListConnectors(userContext("user-1"), &runtimev1.ListConnectorsRequest{})
	if err != nil {
		t.Fatalf("ListConnectors: %v", err)
	}
	remoteOwnerIDs := make([]string, 0, len(resp.GetConnectors()))
	for _, connector := range resp.GetConnectors() {
		if connector.GetKind() == runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED {
			remoteOwnerIDs = append(remoteOwnerIDs, connector.GetOwnerId())
		}
	}
	sort.Strings(remoteOwnerIDs)
	expected := []string{"machine", "user-1"}
	if len(remoteOwnerIDs) != len(expected) {
		t.Fatalf("expected remote owner ids %v, got %v", expected, remoteOwnerIDs)
	}
	for index, value := range expected {
		if index >= len(remoteOwnerIDs) || remoteOwnerIDs[index] != value {
			t.Fatalf("expected remote owner ids %v, got %v", expected, remoteOwnerIDs)
		}
	}
}
func TestSystemManagedRemoteConnectorsRemainImmutable(t *testing.T) {
	svc := newTestService(t)
	if _, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "sys-openai",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "openai",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "system-key"); err != nil {
		t.Fatalf("create system connector: %v", err)
	}
	_, err := svc.UpdateConnector(context.Background(), &runtimev1.UpdateConnectorRequest{
		ConnectorId: "sys-openai",
		Label:       proto.String("renamed"),
	})
	if err == nil {
		t.Fatal("expected immutable error for system-managed connector update")
	}
	if st, _ := status.FromError(err); st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
	_, err = svc.DeleteConnector(context.Background(), &runtimev1.DeleteConnectorRequest{
		ConnectorId: "sys-openai",
	})
	if err == nil {
		t.Fatal("expected immutable error for system-managed connector delete")
	}
	if st, _ := status.FromError(err); st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestUpdateConnectorNoChanges(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.Connector.ConnectorId
	_, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connID,
	})
	if err == nil {
		t.Fatal("expected error for no changes")
	}
}
func TestUpdateConnectorInfersUpdateMaskFromOptionalFields(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
		Label:    "Old",
	})
	connID := resp.Connector.ConnectorId
	updated, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connID,
		Label:       proto.String("New"),
	})
	if err != nil {
		t.Fatalf("UpdateConnector: %v", err)
	}
	if updated.GetConnector().GetLabel() != "New" {
		t.Fatalf("expected inferred update_mask to update label, got %q", updated.GetConnector().GetLabel())
	}
}
func TestUpdateConnectorRejectsUnknownUpdateMaskPath(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.GetConnector().GetConnectorId()
	_, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connID,
		UpdateMask:  &fieldmaskpb.FieldMask{Paths: []string{"unknown_field"}},
	})
	if err == nil {
		t.Fatal("expected invalid_argument for unknown update_mask path")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestUpdateConnectorRejectsMaskPathWithoutOptionalValue(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.GetConnector().GetConnectorId()
	_, err := svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connID,
		UpdateMask:  &fieldmaskpb.FieldMask{Paths: []string{"label"}},
	})
	if err == nil {
		t.Fatal("expected invalid_argument when label path is set without label optional value")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.InvalidArgument {
		t.Fatalf("expected InvalidArgument, got %v", st.Code())
	}
}
func TestUpdateInvalidConnectorKindFailsClosed(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "invalid-kind",
		Kind:        runtimev1.ConnectorKind(99),
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "local",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "")
	if err != nil {
		t.Fatalf("seed invalid kind connector: %v", err)
	}
	_, err = svc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: "invalid-kind",
		Label:       proto.String("Hacked"),
		UpdateMask:  &fieldmaskpb.FieldMask{Paths: []string{"label"}},
	})
	if err == nil {
		t.Fatal("expected invalid error for unknown connector kind")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.FailedPrecondition {
		t.Errorf("expected FailedPrecondition, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_INVALID.String() {
		t.Fatalf("expected AI_CONNECTOR_INVALID, got %s", st.Message())
	}
}
func TestDeleteConnector(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.Connector.ConnectorId
	delResp, err := svc.DeleteConnector(ctx, &runtimev1.DeleteConnectorRequest{
		ConnectorId: connID,
	})
	if err != nil {
		t.Fatalf("DeleteConnector: %v", err)
	}
	if !delResp.Ack.Ok {
		t.Error("expected ack.ok=true")
	}
	// Verify deleted
	_, err = svc.GetConnector(ctx, &runtimev1.GetConnectorRequest{ConnectorId: connID})
	st, _ := status.FromError(err)
	if st.Code() != codes.NotFound {
		t.Errorf("expected NotFound after delete, got %v", st.Code())
	}
}
func TestListConnectorsPageSizeClampTo200(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	// Create >100 connectors to validate page_size clamping behavior.
	for i := 0; i < 120; i++ {
		_, err := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
			Provider: "openai",
			ApiKey:   "key",
		})
		if err != nil {
			t.Fatalf("CreateConnector %d: %v", i, err)
		}
	}
	resp, err := svc.ListConnectors(ctx, &runtimev1.ListConnectorsRequest{
		PageSize: 999,
	})
	if err != nil {
		t.Fatalf("ListConnectors: %v", err)
	}
	if len(resp.GetConnectors()) != 120 {
		t.Fatalf("expected page_size clamp to return all 120 items (<=200 max), got %d", len(resp.GetConnectors()))
	}
	if resp.GetNextPageToken() != "" {
		t.Fatalf("expected no next page token when all items fit in clamped page")
	}
}
func TestDeleteInvalidConnectorKindFailsClosed(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.store.Create(ConnectorRecord{
		ConnectorID: "invalid-kind",
		Kind:        runtimev1.ConnectorKind(99),
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_SYSTEM,
		OwnerID:     "system",
		Provider:    "local",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "")
	if err != nil {
		t.Fatalf("seed invalid kind connector: %v", err)
	}
	_, err = svc.DeleteConnector(ctx, &runtimev1.DeleteConnectorRequest{
		ConnectorId: "invalid-kind",
	})
	if err == nil {
		t.Fatal("expected error deleting invalid kind connector")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.FailedPrecondition {
		t.Fatalf("expected FailedPrecondition, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_INVALID.String() {
		t.Fatalf("expected AI_CONNECTOR_INVALID, got %s", st.Message())
	}
}
func TestDeleteConnectorMissingReturnsNotFound(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	_, err := svc.DeleteConnector(ctx, &runtimev1.DeleteConnectorRequest{
		ConnectorId: "nonexistent",
	})
	if err == nil {
		t.Fatal("expected NotFound for missing connector delete")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.NotFound {
		t.Fatalf("expected NotFound, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND.String() {
		t.Fatalf("expected AI_CONNECTOR_NOT_FOUND, got %s", st.Message())
	}
}
func TestTestConnectorNotFound(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	_, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{
		ConnectorId: "nonexistent",
	})
	if err == nil {
		t.Fatal("expected NotFound for missing connector probe")
	}
	st, _ := status.FromError(err)
	if st.Code() != codes.NotFound {
		t.Fatalf("expected NotFound, got %v", st.Code())
	}
	if st.Message() != runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND.String() {
		t.Fatalf("expected AI_CONNECTOR_NOT_FOUND, got %s", st.Message())
	}
}
func TestTestConnectorDisabled(t *testing.T) {
	svc := newTestService(t)
	ctx := userContext("user-1")
	resp, _ := svc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		ApiKey:   "key",
	})
	connID := resp.Connector.ConnectorId
	// Disable it
	disabled := runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED
	if _, err := svc.store.Update(connID, ConnectorMutations{Status: &disabled}); err != nil {
		t.Fatalf("Update connector status: %v", err)
	}
	testResp, err := svc.TestConnector(ctx, &runtimev1.TestConnectorRequest{
		ConnectorId: connID,
	})
	if err != nil {
		t.Fatalf("TestConnector: %v", err)
	}
	if testResp.Ack.Ok {
		t.Error("expected ack.ok=false for disabled")
	}
	if testResp.Ack.ReasonCode != runtimev1.ReasonCode_AI_CONNECTOR_DISABLED {
		t.Errorf("expected AI_CONNECTOR_DISABLED, got %v", testResp.Ack.ReasonCode)
	}
}
