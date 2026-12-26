package localexecution

import (
	"context"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

// GNMHeadExecutionHost returns a complete, self-contained GLB for one portrait.
type GNMHeadExecutionHost interface {
	ExecuteGNMHead(context.Context, *capabilitydriver.GNMHeadPlan, func() error) ([]byte, error)
}
