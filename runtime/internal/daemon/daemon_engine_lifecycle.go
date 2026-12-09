package daemon

import (
	"fmt"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/health"
)

func llamaExecutionHostConfig(cfg config.Config) (engine.EngineConfig, bool) {
	if !cfg.EngineLlamaEnabled {
		return engine.EngineConfig{}, false
	}
	resolved := engine.DefaultLlamaConfig()
	resolved.Version = strings.TrimSpace(cfg.EngineLlamaVersion)
	resolved.Port = cfg.EngineLlamaPort
	return resolved, true
}

func (d *Daemon) onEngineStateChange(engineName string, status string, detail string) {
	if strings.EqualFold(strings.TrimSpace(engineName), string(engine.EngineLlama)) {
		// llama execution health belongs to the exact job and must never become
		// ambient Runtime readiness or provider routing truth.
		return
	}
	d.statusMu.Lock()
	defer d.statusMu.Unlock()
	if !d.shutdownDeadline.IsZero() {
		return
	}
	snapshot := d.state.Snapshot()
	switch status {
	case "unhealthy":
		d.state.SetStatus(health.StatusDegraded, fmt.Sprintf("engine:%s unhealthy (%s)", engineName, detail))
		d.grpc.SyncServingState()
		appendEngineCrashAudit(d.auditStore, engineName, detail, nil, resolveInternalReasonKey(detail))
	case "healthy":
		if snapshot.Status != health.StatusDegraded || !engineUnhealthyReasonMatches(snapshot.Reason, engineName) {
			return
		}
		if kind, ok := engineKindForName(engineName); ok && isImageRelatedEngine(kind) {
			appendRepairResolvedAudit(d.auditStore, engineName, detail, nil)
		}
		if remaining, ok := d.firstReadinessBlockingUnhealthyEngine(); ok {
			d.state.SetStatus(health.StatusDegraded, fmt.Sprintf("engine:%s unhealthy (%s)", remaining.Kind, remaining.Detail))
		} else {
			d.state.SetStatus(health.StatusReady, "ready")
		}
		d.grpc.SyncServingState()
	}
}

func (d *Daemon) firstReadinessBlockingUnhealthyEngine() (engine.SupervisorInfo, bool) {
	if d.engineMgr == nil {
		return engine.SupervisorInfo{}, false
	}
	for _, info := range d.engineMgr.UnhealthyEngines() {
		// llama.cpp is a capability-scoped private execution Host. Its exact Job
		// health never contributes ambient Runtime readiness.
		if info.Kind == engine.EngineLlama {
			continue
		}
		return info, true
	}
	return engine.SupervisorInfo{}, false
}
