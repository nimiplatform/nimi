package agentsession

import (
	"context"
	"database/sql"
	"errors"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

type PartnerChatCandidate struct {
	Subject    string
	Projection *runtimev1.PartnerChatReceiver
}

// A nonempty subject restricts discovery to that original registration.
type PartnerChatReceivers func(ctx context.Context, accountID, subject string) ([]PartnerChatCandidate, error)

func (s *Service) partnerChatSelection(ctx context.Context, accountID string) (string, error) {
	var subject string
	err := s.store.readDB.QueryRowContext(ctx, "SELECT subject FROM partner_chat_selection WHERE account_id=?", accountID).Scan(&subject)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	return subject, nil
}

func (s *Service) chatCandidates(ctx context.Context, accountID, subject string) ([]PartnerChatCandidate, error) {
	if s.partnerChatReceivers == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
	items, err := s.partnerChatReceivers(ctx, accountID, subject)
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
	return items, nil
}

// SelectedPartnerChatSubject resolves the saved registration afresh for each
// activity. Removal or a change of eligibility must never redirect a message
// to another registration of the same App.
func (s *Service) SelectedPartnerChatSubject(ctx context.Context, accountID string) (string, error) {
	subject, err := s.partnerChatSelection(ctx, accountID)
	if err != nil || subject == "" {
		return "", err
	}
	candidates, err := s.chatCandidates(ctx, accountID, subject)
	if err != nil {
		return "", err
	}
	for _, item := range candidates {
		if item.Subject == subject {
			// Selection may have changed during filesystem and registration reads.
			current, err := s.partnerChatSelection(ctx, accountID)
			if err != nil || current != subject {
				return "", err
			}
			return subject, nil
		}
	}
	return "", nil
}

func (s *Service) GetPartnerChatReceiver(ctx context.Context, _ *runtimev1.GetPartnerChatReceiverRequest) (*runtimev1.GetPartnerChatReceiverResponse, error) {
	accountID, err := s.receiverOwner(ctx)
	if err != nil {
		return nil, err
	}
	candidates, err := s.chatCandidates(ctx, accountID, "")
	if err != nil {
		return nil, err
	}
	selected, err := s.partnerChatSelection(ctx, accountID)
	if err != nil {
		return nil, err
	}
	response := &runtimev1.GetPartnerChatReceiverResponse{}
	for _, item := range candidates {
		response.Candidates = append(response.Candidates, item.Projection)
		if item.Subject == selected {
			response.Selected = item.Projection
		}
	}
	response.SelectionUnavailable = selected != "" && response.Selected == nil
	return response, nil
}

func (s *Service) SetPartnerChatReceiver(ctx context.Context, req *runtimev1.SetPartnerChatReceiverRequest) (*runtimev1.SetPartnerChatReceiverResponse, error) {
	accountID, err := s.receiverOwner(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil || len(req.ProtoReflect().GetUnknown()) != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	response := &runtimev1.SetPartnerChatReceiverResponse{}
	if req.SourceRef == "" {
		_, err = s.store.writeDB.ExecContext(ctx, "DELETE FROM partner_chat_selection WHERE account_id=?", accountID)
	} else {
		candidates, readErr := s.chatCandidates(ctx, accountID, "")
		if readErr != nil {
			return nil, readErr
		}
		for _, candidate := range candidates {
			if candidate.Projection.GetSourceRef() == req.SourceRef {
				_, err = s.store.writeDB.ExecContext(ctx, "INSERT INTO partner_chat_selection(account_id,subject) VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET subject=excluded.subject", accountID, candidate.Subject)
				response.Selected = candidate.Projection
				break
			}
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
