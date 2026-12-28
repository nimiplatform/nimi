package agentsession

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

type InstalledPCWorkReceiver struct {
	Subject    string
	Projection *runtimev1.PcWorkHandoffReceiver
}

// An empty subject lists candidates. An exact subject checks current
// registration and committed package authority independently of preference.
type PCWorkReceivers func(ctx context.Context, accountID, subject string) ([]InstalledPCWorkReceiver, error)

// Home's protected owner connection binds a new PC task to the account selection.
func (s *Service) bindHomePCWorkReceiver(ctx context.Context, row *sessionRow) error {
	if row.Record.GetSessionKind() != "pc_work" || row.HandoffRecipientSubject != "" || s.pcWorkOwner == nil {
		return nil
	}
	owner, ok := s.pcWorkOwner(ctx)
	if !ok {
		return nil
	}
	if owner != row.AccountID {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	receiver, err := s.currentPCWorkReceiver(ctx, owner)
	if errors.Is(err, ErrNamedRecipientUnavailable) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if err != nil {
		return err
	}
	row.HandoffRecipientSubject = receiver.Subject
	row.HandoffRecipientAppID = receiver.Projection.GetAppId()
	return nil
}

func (s *Service) currentPCWorkReceiver(ctx context.Context, accountID string) (InstalledPCWorkReceiver, error) {
	var subject string
	err := s.store.readDB.QueryRowContext(ctx, "SELECT subject FROM pc_work_handoff_selection WHERE account_id=?", accountID).Scan(&subject)
	if errors.Is(err, sql.ErrNoRows) {
		return s.defaultPCWorkReceiver(ctx, accountID)
	}
	if err != nil {
		return InstalledPCWorkReceiver{}, err
	}
	return s.installedPCWorkReceiver(ctx, accountID, subject)
}

func (s *Service) defaultPCWorkReceiver(ctx context.Context, accountID string) (InstalledPCWorkReceiver, error) {
	if s.pcWorkReceivers != nil {
		receivers, err := s.pcWorkReceivers(ctx, accountID, "")
		if err != nil {
			return InstalledPCWorkReceiver{}, err
		}
		for _, receiver := range receivers {
			if receiver.Projection.GetIncludedWithHome() {
				return receiver, nil
			}
		}
	}
	return InstalledPCWorkReceiver{}, ErrNamedRecipientUnavailable
}

func (s *Service) installedPCWorkReceiver(ctx context.Context, accountID, subject string) (InstalledPCWorkReceiver, error) {
	if subject != "" && s.pcWorkReceivers != nil {
		receivers, err := s.pcWorkReceivers(ctx, accountID, subject)
		if err != nil {
			return InstalledPCWorkReceiver{}, err
		}
		for _, receiver := range receivers {
			if receiver.Subject == subject {
				return receiver, nil
			}
		}
	}
	return InstalledPCWorkReceiver{}, ErrNamedRecipientUnavailable
}

func (s *Service) verifyNamedRecipient(ctx context.Context, accountID, subject, appID string) (bool, error) {
	receiver, err := s.installedPCWorkReceiver(ctx, accountID, subject)
	if errors.Is(err, ErrNamedRecipientUnavailable) {
		return false, nil
	}
	return err == nil && receiver.Projection.GetAppId() == appID, err
}

func (s *Service) receiverOwner(ctx context.Context) (string, error) {
	if s.pcWorkOwner != nil {
		if accountID, ok := s.pcWorkOwner(ctx); ok && accountID != "" {
			return accountID, nil
		}
	}
	return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
}

func handoffReceiverForApp(receiver *runtimev1.PcWorkHandoffReceiver) *runtimev1.PcWorkHandoffReceiver {
	return &runtimev1.PcWorkHandoffReceiver{
		AppId: receiver.GetAppId(), DisplayName: receiver.GetDisplayName(),
		ActivitySourceRef: receiver.GetActivitySourceRef(),
		IncludedWithHome:  receiver.GetIncludedWithHome(),
	}
}

func (s *Service) GetSelectedPcWorkHandoffReceiver(ctx context.Context, _ *runtimev1.GetSelectedPcWorkHandoffReceiverRequest) (*runtimev1.GetSelectedPcWorkHandoffReceiverResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentSessionHandoffReceiverGet)
	if err != nil {
		return nil, err
	}
	if decision.TrustClass == accountservice.LocalAppTrustClassRemote && !hasPersonalScope(decision) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	// A renewed connection keeps the draft only within the same verified
	// account, registration and admission. The receiver may change separately.
	scope := sha256HexString(fmt.Sprintf("pc-brief/%x/%q/%q/%d/%q/%d/%d",
		decision.RuntimeBootEpoch, decision.RealmEnvironmentID, decision.AccountID, decision.AccountGeneration,
		decision.RegisteredAppSubject, decision.SourceGeneration, decision.DeclarationGeneration))
	response := &runtimev1.GetSelectedPcWorkHandoffReceiverResponse{SenderScopeRef: scope}
	receiver, err := s.currentPCWorkReceiver(ctx, decision.AccountID)
	if errors.Is(err, ErrNamedRecipientUnavailable) {
		return response, nil
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	response.Selected = handoffReceiverForApp(receiver.Projection)
	return response, nil
}

func (s *Service) GetPcWorkHandoffReceiver(ctx context.Context, _ *runtimev1.GetPcWorkHandoffReceiverRequest) (*runtimev1.GetPcWorkHandoffReceiverResponse, error) {
	accountID, err := s.receiverOwner(ctx)
	if err != nil {
		return nil, err
	}
	if s.pcWorkReceivers == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	receivers, err := s.pcWorkReceivers(ctx, accountID, "")
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	var selected string
	err = s.store.readDB.QueryRowContext(ctx, "SELECT subject FROM pc_work_handoff_selection WHERE account_id=?", accountID).Scan(&selected)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	response := &runtimev1.GetPcWorkHandoffReceiverResponse{}
	for _, receiver := range receivers {
		response.Candidates = append(response.Candidates, receiver.Projection)
		if receiver.Subject == selected || errors.Is(err, sql.ErrNoRows) && receiver.Projection.GetIncludedWithHome() {
			response.Selected = receiver.Projection
		}
	}
	return response, nil
}

func (s *Service) SetPcWorkHandoffReceiver(ctx context.Context, req *runtimev1.SetPcWorkHandoffReceiverRequest) (*runtimev1.SetPcWorkHandoffReceiverResponse, error) {
	accountID, err := s.receiverOwner(ctx)
	if err != nil {
		return nil, err
	}
	response := &runtimev1.SetPcWorkHandoffReceiverResponse{}
	if len(req.GetLaunchSelector()) == 0 {
		receiver, readErr := s.defaultPCWorkReceiver(ctx, accountID)
		if readErr != nil && !errors.Is(readErr, ErrNamedRecipientUnavailable) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		_, err = s.store.writeDB.ExecContext(ctx, "DELETE FROM pc_work_handoff_selection WHERE account_id=?", accountID)
		response.Selected = receiver.Projection
	} else {
		if s.pcWorkReceivers == nil {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		receivers, readErr := s.pcWorkReceivers(ctx, accountID, "")
		if readErr != nil {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		for _, receiver := range receivers {
			if !bytes.Equal(receiver.Projection.GetLaunchSelector(), req.GetLaunchSelector()) {
				continue
			}
			_, err = s.store.writeDB.ExecContext(ctx, "INSERT INTO pc_work_handoff_selection(account_id,subject) VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET subject=excluded.subject", accountID, receiver.Subject)
			response.Selected = receiver.Projection
			break
		}
		if response.Selected == nil {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	return response, nil
}
