package agentsession

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	maxOfflineRecallPointers = 2
	maxOfflineRecallBytes    = 1536
)

// OfflineRecallPointer represents a recalled Cognition v5 session_ref pointer.
type OfflineRecallPointer struct {
	WorkSessionRef string
	TopicSummary   string
	Score          float64
}

// BuildOfflineSessionRecallInjection performs Stage 3's two-phase offline
// secondary receipt lookup from sessions.db:
//   - Authorizes each pointer against current reader, Agent binding, trust tier, and non-deleted state
//   - Reads latest_receipt_json directly from sessions.db (works 100% offline with Harness closed!)
//   - Caps to Top-2 pointers and <= 1.5 KiB total non-instruction data frame
//
// @nimi-authority: rule.nimi.cognition.runtime-bridge.session-pointer-and-delete-session
func (s *Service) BuildOfflineSessionRecallInjection(
	ctx context.Context,
	in BrainTurnExecutionInput,
	pointers []OfflineRecallPointer,
) (string, []string, error) {
	decision := in.CallerDecision
	agentBinding := in.Session.GetAgentBinding()
	personal := in.Session.GetPublisherScopeKey() == personalScopeKey
	if len(pointers) == 0 || agentBinding == "" || (personal && (!isPersonalInbox(in.Session) || !hasPersonalScope(decision))) {
		return "", nil, nil
	}
	reader := s.visibilityForReader(ctx, decision, personal)
	reader.ContentOnly = true
	sorted := append([]OfflineRecallPointer(nil), pointers...)
	sort.SliceStable(sorted, func(i, j int) bool {
		return sorted[i].Score > sorted[j].Score
	})

	type entry struct {
		WorkSessionRef string `json:"workSessionRef"`
		Title          string `json:"title"`
		Status         string `json:"status"`
		UpdatedAt      string `json:"updatedAt"`
		Receipt        string `json:"latestReceipt,omitempty"`
	}

	var entries []entry
	var includedRefs []string

	for _, ptr := range sorted {
		if len(entries) >= maxOfflineRecallPointers {
			break
		}
		ref := strings.TrimSpace(ptr.WorkSessionRef)
		if ref == "" {
			continue
		}
		sess, err := s.store.GetSession(ctx, decision.AccountID, ref)
		if err != nil || sess == nil || sess.DeletedAt != "" {
			continue
		}
		if sess.Record.GetAgentBinding() != agentBinding {
			continue
		}
		if sess.ContentRestricted {
			// Named Harness handoff briefs are authorized only for their named task;
			// never inject them into cross-session general Q&A recall or model input.
			continue
		}
		if !reader.canRead(sess) {
			// Unauthorized pointer titles MUST NEVER enter model context!
			continue
		}
		if sess.Record.GetTrustTier() != "trusted" || sess.Record.GetSessionKind() == "channel_external" {
			// Taint-gated external/untrusted channel receipts are never injected into trusted recall.
			continue
		}
		item := entry{
			WorkSessionRef: ref,
			Title:          truncateUTF8ByBytes(sess.Record.GetTitle(), 120),
			Status:         sess.Record.GetStatus(),
			UpdatedAt:      sess.Record.GetUpdatedAt(),
		}
		// Personal readers may see task status, never raw Body receipts or
		// workspace paths, even when the submitting host can also manage them.
		if !personal {
			item.Receipt = truncateUTF8ByBytes(strings.TrimSpace(sess.Record.GetLatestReceiptJson()), 512)
		}
		candidateEntries := append(append([]entry(nil), entries...), item)
		candidateRaw, _ := json.Marshal(candidateEntries)
		candidateFrame := "<recalled_session_receipts_data>\n" + string(candidateRaw) + "\n</recalled_session_receipts_data>"
		if len(candidateFrame) > maxOfflineRecallBytes {
			break
		}
		entries = candidateEntries
		includedRefs = append(includedRefs, ref)
	}
	if len(entries) == 0 {
		return "", nil, nil
	}
	raw, _ := json.Marshal(entries)
	frame := "<recalled_session_receipts_data>\n" + string(raw) + "\n</recalled_session_receipts_data>"
	return frame, includedRefs, nil
}

func truncateUTF8ByBytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	if maxBytes <= 0 {
		return ""
	}
	n := 0
	for n < len(s) {
		_, size := utf8.DecodeRuneInString(s[n:])
		if size <= 0 || n+size > maxBytes {
			break
		}
		n += size
	}
	return s[:n]
}
