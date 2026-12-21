package remoteexecution

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"strings"
)

// JobAuthority is transient current authority supplied by the Runtime Job
// owner. It is never reconstructed from a stored ownership tuple.
type JobAuthority interface {
	JobID() string
	WithCurrent(context.Context, func() error) error
	WithOutbound(context.Context, func() error) error
}

type jobAuthorityKey struct{}
type asyncJobKey struct{}

func WithAsyncJob(ctx context.Context) context.Context {
	return context.WithValue(ctx, asyncJobKey{}, true)
}
func isAsyncJob(ctx context.Context) bool { value, _ := ctx.Value(asyncJobKey{}).(bool); return value }

func WithJobAuthority(ctx context.Context, authority JobAuthority) context.Context {
	return context.WithValue(WithAsyncJob(ctx), jobAuthorityKey{}, authority)
}

func jobAuthorityFromContext(ctx context.Context) JobAuthority {
	authority, _ := ctx.Value(jobAuthorityKey{}).(JobAuthority)
	return authority
}

func withJobOutboundAuthority(ctx context.Context, jobID string, begin func() error) error {
	if authority := jobAuthorityFromContext(ctx); authority != nil {
		if authority.JobID() != jobID {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return authority.WithOutbound(ctx, begin)
	}
	return begin()
}

func (h *ProviderMediaHost) jobOutboundContext(ctx context.Context, captured connector.ConnectorRecord, audit MediaDispatchAudit) context.Context {
	if h != nil && h.transport != nil {
		ctx = nimillm.WithOutboundTransportProvider(ctx, h.transport)
	}
	if !isAsyncJob(ctx) || strings.TrimSpace(captured.CredentialCustodyRef) == "" {
		return ctx
	}
	return nimillm.WithOutboundGate(ctx, func(step context.Context, handoff func() error) error {
		jobID, err := connector.JobIDForCredentialCustodyRef(captured.CredentialCustodyRef)
		if err != nil {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
		}
		begin := func() error {
			return h.connectors.BeginJobOutbound(step, jobID, audit.AccountID, captured, func() error {
				if mark, _ := ctx.Value(jobDispatchIntentKey{}).(func(context.Context) error); mark != nil {
					if err := mark(step); err != nil {
						return err
					}
				}
				return handoff()
			})
		}
		return withJobOutboundAuthority(step, jobID, begin)
	})
}

type jobDispatchIntentKey struct{}
type immediateDispatchObserverKey struct{}

// WithJobDispatchIntent is supplied by the original Job writer for its create
// execution. Query/stop of a retained receipt does not mint another intent.
func WithJobDispatchIntent(ctx context.Context, mark func(context.Context) error) context.Context {
	return context.WithValue(ctx, jobDispatchIntentKey{}, mark)
}

// NotifyJobDispatchIntent invokes the Job dispatch intent callback on ctx if
// present, marking that an outbound provider request may have been dispatched.
func NotifyJobDispatchIntent(ctx context.Context) error {
	if ctx == nil {
		return nil
	}
	if mark, _ := ctx.Value(jobDispatchIntentKey{}).(func(context.Context) error); mark != nil {
		return mark(ctx)
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r122
// WithImmediateDispatchObserver marks the earliest point where an immediate
// Cloud execution may reach the remote provider transport.
func WithImmediateDispatchObserver(ctx context.Context, mark func()) context.Context {
	if mark == nil {
		return ctx
	}
	return context.WithValue(ctx, immediateDispatchObserverKey{}, mark)
}

func NotifyImmediateDispatch(ctx context.Context) {
	if ctx == nil {
		return
	}
	if mark, _ := ctx.Value(immediateDispatchObserverKey{}).(func()); mark != nil {
		mark()
	}
}
