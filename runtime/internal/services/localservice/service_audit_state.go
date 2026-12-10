package localservice

import (
	"context"
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/pagination"
	"github.com/oklog/ulid/v2"
)

func (s *Service) ListLocalAudits(_ context.Context, req *runtimev1.ListLocalAuditsRequest) (*runtimev1.ListLocalAuditsResponse, error) {
	s.mu.RLock()
	source := make([]*runtimev1.LocalAuditEvent, len(s.audits))
	for i, event := range s.audits {
		source[i] = cloneLocalAuditEvent(event)
	}
	s.mu.RUnlock()

	eventTypes := make(map[string]bool)
	for _, item := range req.GetEventTypes() {
		normalized := strings.TrimSpace(item)
		if normalized != "" {
			eventTypes[normalized] = true
		}
	}
	if eventType := strings.TrimSpace(req.GetEventType()); eventType != "" {
		eventTypes[eventType] = true
	}

	filtered := make([]*runtimev1.LocalAuditEvent, 0, len(source))
	for _, event := range source {
		if !matchesLocalAuditFilter(event, req, eventTypes) {
			continue
		}
		filtered = append(filtered, event)
	}
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].GetOccurredAt() == filtered[j].GetOccurredAt() {
			return filtered[i].GetId() > filtered[j].GetId()
		}
		return filtered[i].GetOccurredAt() > filtered[j].GetOccurredAt()
	})

	pageSize := int(req.GetPageSize())
	if pageSize <= 0 {
		pageSize = 50
	}
	if pageSize > 200 {
		pageSize = 200
	}

	filterDigest := localAuditsFilterDigest(req)
	start, end, next, err := resolvePageBounds(req.GetPageToken(), filterDigest, int32(pageSize), 50, 200, len(filtered))
	if err != nil {
		return nil, err
	}
	return &runtimev1.ListLocalAuditsResponse{
		Events:        filtered[start:end],
		NextPageToken: next,
	}, nil
}

func localAuditsFilterDigest(req *runtimev1.ListLocalAuditsRequest) string {
	timeRangeFrom := ""
	timeRangeTo := ""
	if tr := req.GetTimeRange(); tr != nil {
		timeRangeFrom = strings.TrimSpace(tr.GetFrom())
		timeRangeTo = strings.TrimSpace(tr.GetTo())
	}
	return pagination.FilterDigest(
		strings.TrimSpace(req.GetEventType()),
		strings.Join(req.GetEventTypes(), ","),
		strings.TrimSpace(req.GetSource()),
		strings.TrimSpace(req.GetModality()),
		strings.TrimSpace(req.GetTargetId()),
		strings.TrimSpace(req.GetReasonCode()),
		strings.TrimSpace(req.GetAppId()),
		strings.TrimSpace(req.GetSubjectUserId()),
		timeRangeFrom,
		timeRangeTo,
	)
}

func (s *Service) appendRuntimeAuditLocked(event *runtimev1.LocalAuditEvent) error {
	if event == nil {
		return nil
	}
	previous := append([]*runtimev1.LocalAuditEvent(nil), s.audits...)
	eventCopy := cloneLocalAuditEvent(event)
	// K-AUDIT-005 / K-AUDIT-017: mask sensitive payload fields at the audit
	// write layer before persistence, matching the global audit store.
	if eventCopy.GetPayload() != nil {
		maskLocalAuditFields(eventCopy.Payload.GetFields())
	}
	if eventCopy.GetId() == "" {
		eventCopy.Id = "audit_" + ulid.Make().String()
	}
	if eventCopy.GetOccurredAt() == "" {
		eventCopy.OccurredAt = nowISO()
	}
	if strings.TrimSpace(eventCopy.GetTraceId()) == "" {
		eventCopy.TraceId = ulid.Make().String()
	}
	if strings.TrimSpace(eventCopy.GetDomain()) == "" {
		eventCopy.Domain = localAuditDomain
	}
	if strings.TrimSpace(eventCopy.GetOperation()) == "" {
		eventCopy.Operation = strings.TrimSpace(eventCopy.GetEventType())
	}
	if strings.TrimSpace(eventCopy.GetOperation()) == "" {
		eventCopy.Operation = "local_runtime_event"
	}
	if strings.TrimSpace(eventCopy.GetReasonCode()) == "" {
		eventCopy.ReasonCode = "LOCAL_AUDIT_REASON_CODE_REQUIRED"
	}
	s.audits = append([]*runtimev1.LocalAuditEvent{eventCopy}, s.audits...)
	capacity := s.effectiveLocalAuditCapacity()
	if len(s.audits) > capacity {
		s.audits = append([]*runtimev1.LocalAuditEvent(nil), s.audits[:capacity]...)
	}
	if err := s.persistStateLocked(); err != nil {
		s.audits = previous
		return err
	}
	return nil
}

func matchesLocalAuditFilter(event *runtimev1.LocalAuditEvent, req *runtimev1.ListLocalAuditsRequest, eventTypes map[string]bool) bool {
	if event == nil {
		return false
	}
	if len(eventTypes) > 0 && !eventTypes[event.GetEventType()] {
		return false
	}
	if source := strings.TrimSpace(req.GetSource()); source != "" && event.GetSource() != source {
		return false
	}
	if modality := strings.TrimSpace(req.GetModality()); modality != "" && event.GetModality() != modality {
		return false
	}
	if reasonCode := strings.TrimSpace(req.GetReasonCode()); reasonCode != "" && event.GetReasonCode() != reasonCode {
		return false
	}
	if appID := strings.TrimSpace(req.GetAppId()); appID != "" && event.GetAppId() != appID {
		return false
	}
	if subjectUserID := strings.TrimSpace(req.GetSubjectUserId()); subjectUserID != "" && event.GetSubjectUserId() != subjectUserID {
		return false
	}
	if targetID := strings.TrimSpace(req.GetTargetId()); targetID != "" {
		payload := structToMap(event.GetPayload())
		if payloadTargetID := strings.TrimSpace(fmt.Sprintf("%v", payload["targetId"])); payloadTargetID != targetID {
			return false
		}
	}
	if tr := req.GetTimeRange(); tr != nil {
		from := strings.TrimSpace(tr.GetFrom())
		if from != "" && event.GetOccurredAt() < from {
			return false
		}
		to := strings.TrimSpace(tr.GetTo())
		if to != "" && event.GetOccurredAt() > to {
			return false
		}
	}
	return true
}
