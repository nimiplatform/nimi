package agentsession

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// canonicalOrderWorkingMessages aligns Runtime ledger verification with
// pi-durable's `orderToolResults`: each assistant turn carrying tool calls is
// immediately followed by its matching toolResult messages in assistant order,
// followed by subsequent user messages.
// @nimi-authority: rule.nimi.runtime.agent-participation.body-step-symbiosis
func canonicalOrderWorkingMessages(messages []*runtimev1.BodyWorkingMessage) []*runtimev1.BodyWorkingMessage {
	if len(messages) == 0 {
		return nil
	}
	toolResultsByID := make(map[string][]*runtimev1.BodyWorkingMessage)
	for _, msg := range messages {
		if msg == nil {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(msg.GetRole()), "toolResult") || strings.EqualFold(strings.TrimSpace(msg.GetRole()), "tool") {
			id := strings.TrimSpace(msg.GetToolCallId())
			toolResultsByID[id] = append(toolResultsByID[id], msg)
		}
	}
	consumed := make(map[*runtimev1.BodyWorkingMessage]bool)
	ordered := make([]*runtimev1.BodyWorkingMessage, 0, len(messages))
	for _, msg := range messages {
		if msg == nil || consumed[msg] {
			continue
		}
		role := strings.TrimSpace(msg.GetRole())
		if strings.EqualFold(role, "toolResult") || strings.EqualFold(role, "tool") {
			continue
		}
		ordered = append(ordered, msg)
		consumed[msg] = true
		if strings.EqualFold(role, "assistant") {
			callIDs := extractAssistantToolCallIDs(msg.GetContentJson())
			for _, id := range callIDs {
				for _, tr := range toolResultsByID[id] {
					if !consumed[tr] {
						ordered = append(ordered, tr)
						consumed[tr] = true
					}
				}
			}
		}
	}
	// Append any remaining unmatched toolResult messages deterministically in original order.
	for _, msg := range messages {
		if msg != nil && !consumed[msg] {
			ordered = append(ordered, msg)
			consumed[msg] = true
		}
	}
	return ordered
}

func extractAssistantToolCallIDs(contentJSON string) []string {
	var parsed any
	if err := json.Unmarshal([]byte(contentJSON), &parsed); err != nil {
		return nil
	}
	var ids []string
	var walk func(v any)
	walk = func(v any) {
		switch node := v.(type) {
		case []any:
			for _, item := range node {
				walk(item)
			}
		case map[string]any:
			typ, _ := node["type"].(string)
			if typ == "toolCall" || typ == "tool_use" || typ == "tool_call" {
				if id, ok := node["id"].(string); ok && strings.TrimSpace(id) != "" {
					ids = append(ids, strings.TrimSpace(id))
				} else if id, ok := node["callId"].(string); ok && strings.TrimSpace(id) != "" {
					ids = append(ids, strings.TrimSpace(id))
				}
			}
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(parsed)
	return ids
}

func normalizeCompactionSummaryText(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	if strings.HasPrefix(text, piDurableSummaryPrefix) && strings.HasSuffix(text, piDurableSummarySuffix) {
		text = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(text, piDurableSummaryPrefix), piDurableSummarySuffix))
	}
	return text
}

func bodyInputContent(raw string) (string, bool) {
	var text string
	if err := json.Unmarshal([]byte(raw), &text); err == nil {
		return text, text != ""
	}
	var blocks []struct {
		Type string
		Text string
	}
	if json.Unmarshal([]byte(raw), &blocks) != nil {
		return "", false
	}
	var content strings.Builder
	for _, block := range blocks {
		if block.Type != "text" {
			return "", false
		}
		content.WriteString(block.Text)
	}
	return content.String(), content.Len() > 0
}

func extractSemanticTextContent(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var asString string
	if err := json.Unmarshal([]byte(trimmed), &asString); err == nil {
		return normalizeCompactionSummaryText(asString)
	}
	var blocks []map[string]any
	if err := json.Unmarshal([]byte(trimmed), &blocks); err == nil {
		var sb strings.Builder
		onlyText := true
		for _, blk := range blocks {
			typ, _ := blk["type"].(string)
			if typ == "text" {
				if txt, ok := blk["text"].(string); ok {
					sb.WriteString(txt)
				}
				continue
			}
			onlyText = false
		}
		if onlyText && sb.Len() > 0 {
			return normalizeCompactionSummaryText(sb.String())
		}
	}
	return normalizeCompactionSummaryText(canonicalJSONString(trimmed))
}

func jsonMarshalNoEscape(value any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return "", err
	}
	return strings.TrimSuffix(buf.String(), "\n"), nil
}

func canonicalJSONString(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var parsed any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return trimmed
	}
	encoded, err := jsonMarshalNoEscape(parsed)
	if err != nil {
		return trimmed
	}
	return encoded
}

type semanticToolCall struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ArgsJSON string `json:"args"`
}

func extractSemanticAssistantTurn(raw string) (string, []semanticToolCall) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	var asString string
	if err := json.Unmarshal([]byte(trimmed), &asString); err == nil {
		return normalizeCompactionSummaryText(asString), nil
	}
	var blocks []map[string]any
	if err := json.Unmarshal([]byte(trimmed), &blocks); err != nil {
		return normalizeCompactionSummaryText(trimmed), nil
	}
	var textParts strings.Builder
	var calls []semanticToolCall
	for _, blk := range blocks {
		typ, _ := blk["type"].(string)
		switch typ {
		case "text":
			if txt, ok := blk["text"].(string); ok {
				textParts.WriteString(txt)
			}
		case "toolCall", "tool_use", "tool_call":
			id, _ := blk["id"].(string)
			if strings.TrimSpace(id) == "" {
				id, _ = blk["callId"].(string)
			}
			name, _ := blk["name"].(string)
			argsRaw := "{}"
			if argsVal, ok := blk["arguments"]; ok && argsVal != nil {
				if s, ok := argsVal.(string); ok {
					argsRaw = canonicalJSONString(s)
				} else if encoded, err := jsonMarshalNoEscape(argsVal); err == nil {
					argsRaw = encoded
				}
			}
			calls = append(calls, semanticToolCall{
				ID:       strings.TrimSpace(id),
				Name:     strings.TrimSpace(name),
				ArgsJSON: argsRaw,
			})
		}
	}
	return strings.TrimSpace(textParts.String()), calls
}

func buildAssistantWorkingMessage(assistantText string, issuedCalls []*runtimev1.BodyToolCall) *runtimev1.BodyWorkingMessage {
	blocks := make([]map[string]any, 0, 1+len(issuedCalls))
	if trimmed := strings.TrimSpace(assistantText); trimmed != "" {
		blocks = append(blocks, map[string]any{
			"type": "text",
			"text": trimmed,
		})
	}
	for _, c := range issuedCalls {
		if c == nil || strings.TrimSpace(c.GetCallId()) == "" {
			continue
		}
		var argsObj any = map[string]any{}
		if raw := strings.TrimSpace(c.GetArgumentsJson()); raw != "" {
			if err := json.Unmarshal([]byte(raw), &argsObj); err != nil {
				argsObj = raw
			}
		}
		blocks = append(blocks, map[string]any{
			"type":      "toolCall",
			"id":        strings.TrimSpace(c.GetCallId()),
			"name":      strings.TrimSpace(c.GetName()),
			"arguments": argsObj,
		})
	}
	encoded, _ := json.Marshal(blocks)
	return &runtimev1.BodyWorkingMessage{
		Role:        "assistant",
		ContentJson: string(encoded),
	}
}

func canonicalizeMessagesBytes(messages []*runtimev1.BodyWorkingMessage) []byte {
	type canonMsg struct {
		Role       string             `json:"role"`
		Text       string             `json:"text,omitempty"`
		ToolCalls  []semanticToolCall `json:"toolCalls,omitempty"`
		ToolCallID string             `json:"toolCallId,omitempty"`
		ToolName   string             `json:"toolName,omitempty"`
		IsError    bool               `json:"isError,omitempty"`
		Content    string             `json:"content,omitempty"`
	}
	ordered := canonicalOrderWorkingMessages(messages)
	out := make([]canonMsg, 0, len(ordered))
	for _, m := range ordered {
		role := strings.ToLower(strings.TrimSpace(m.GetRole()))
		switch role {
		case "assistant":
			txt, calls := extractSemanticAssistantTurn(m.GetContentJson())
			out = append(out, canonMsg{
				Role:      "assistant",
				Text:      txt,
				ToolCalls: calls,
			})
		case "toolresult", "tool":
			out = append(out, canonMsg{
				Role:       "toolResult",
				ToolCallID: strings.TrimSpace(m.GetToolCallId()),
				ToolName:   strings.TrimSpace(m.GetToolName()),
				IsError:    m.GetIsError(),
				Content:    canonicalJSONString(m.GetContentJson()),
			})
		default:
			out = append(out, canonMsg{
				Role: "user",
				Text: extractSemanticTextContent(m.GetContentJson()),
			})
		}
	}
	b, _ := json.Marshal(out)
	return b
}

func isExactMessageSuffix(full, tail []*runtimev1.BodyWorkingMessage) bool {
	if len(tail) == 0 {
		return true
	}
	if len(tail) > len(full) {
		return false
	}
	return bytes.Equal(
		canonicalizeMessagesBytes(full[len(full)-len(tail):]),
		canonicalizeMessagesBytes(tail),
	)
}

func (s *Service) computeHMAC(parts ...[]byte) string {
	mac := hmac.New(sha256.New, s.ledgerSecret)
	for i, part := range parts {
		if i > 0 {
			_, _ = mac.Write([]byte{0x00})
		}
		_, _ = mac.Write(part)
	}
	return hex.EncodeToString(mac.Sum(nil))
}

func sanitizeAdvisoryField(v string, maxBytes int) string {
	clean := strings.ReplaceAll(strings.ToValidUTF8(v, ""), "</untrusted_workspace_data>", "")
	clean = strings.ReplaceAll(clean, "<untrusted_workspace_data", "")
	clean = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '<' || r == '>' {
			return -1
		}
		return r
	}, clean)
	clean = strings.TrimSpace(sanitizeWorkspaceInstructions(clean))
	return truncateUTF8ByBytes(clean, maxBytes)
}

func sanitizeWorkspaceInstructions(input string) string {
	input = strings.ReplaceAll(strings.ToValidUTF8(input, ""), "\r\n", "\n")
	input = strings.ReplaceAll(input, "\r", "\n")
	clean := strings.Map(func(r rune) rune {
		if r == '\n' {
			return r
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, input)
	// Replace both delimiters with a space so adjacent fragments cannot re-form them.
	return strings.NewReplacer("[RUNTIME_ADVISORY_CONTEXT]", " ", "[/RUNTIME_ADVISORY_CONTEXT]", " ").Replace(clean)
}

func buildUntrustedAdvisoryBlock(advisory *runtimev1.BodyAdvisoryContext) string {
	if advisory == nil {
		return ""
	}
	var nonceBytes [16]byte
	_, _ = rand.Read(nonceBytes[:])
	nonce := hex.EncodeToString(nonceBytes[:])
	const maxAdvisoryTools = 64
	rawTools := advisory.GetToolNames()
	if len(rawTools) > maxAdvisoryTools {
		rawTools = rawTools[:maxAdvisoryTools]
	}
	toolNames := make([]string, 0, len(rawTools))
	for _, name := range rawTools {
		if clean := sanitizeAdvisoryField(name, 64); clean != "" {
			toolNames = append(toolNames, clean)
		}
	}
	payload, _ := json.Marshal(map[string]any{
		"workspaceInstructions": sanitizeWorkspaceInstructions(advisory.GetWorkspaceInstructions()),
		"workspaceName":         sanitizeAdvisoryField(advisory.GetWorkspaceName(), 128),
		"permissionMode":        sanitizeAdvisoryField(advisory.GetPermissionMode(), 64),
		"toolNames":             toolNames,
	})
	return fmt.Sprintf("<untrusted_workspace_data nonce=\"%s\">%s</untrusted_workspace_data>", nonce, string(payload))
}

func decodeIssuedWindow(raw string) []string {
	var out []string
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

func appendIssuedToolCallIDs(existing []string, calls []*runtimev1.BodyToolCall) []string {
	seen := make(map[string]struct{}, len(existing))
	for _, id := range existing {
		seen[id] = struct{}{}
	}
	for _, c := range calls {
		id := strings.TrimSpace(c.GetCallId())
		if id == "" {
			continue
		}
		if _, exists := seen[id]; !exists {
			seen[id] = struct{}{}
			existing = append(existing, id)
		}
	}
	if len(existing) > maxIssuedToolCallWindow {
		existing = existing[len(existing)-maxIssuedToolCallWindow:]
	}
	return existing
}

func containsString(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

func isAllowedBodyWorkingRole(role string) bool {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "user", "assistant", "tool", "toolresult":
		return true
	default:
		return false
	}
}

func (s *Service) qualifyLedger(ctx context.Context, ledger *ledgerRecord, qualifier ReadSetQualifier) (bool, int64, error) {
	valid, epoch, err := qualifier(ctx, ledger.AccountID, ledger.AgentBinding, ledger.WorkSessionRef, ledger.ReadSetEpoch)
	if !valid || err != nil {
		return valid, epoch, err
	}
	reads, err := s.store.sessionMemoryReads(ctx, ledger.AccountID, ledger.WorkSessionRef)
	if err != nil {
		return false, epoch, err
	}
	for _, read := range reads {
		if s.qualifyMemory == nil {
			return false, epoch, nil
		}
		qualified, err := s.qualifyMemory(ctx, ledger.AgentBinding, read)
		if err != nil {
			return false, epoch, err
		}
		for _, ref := range read.Refs {
			if !qualified[ref] {
				return false, epoch, nil
			}
		}
	}
	return true, epoch, nil
}

func (s *Service) checkStepMemoryReadSet(
	stepCtx context.Context,
	accountID, agentBinding, deviceID, ns, ref string,
	ledger *ledgerRecord,
	qualifier ReadSetQualifier,
	now time.Time,
) (int64, error) {
	readSetEpoch := ledger.ReadSetEpoch
	if qualifier != nil {
		valid, currentEpoch, qErr := s.qualifyLedger(stepCtx, ledger, qualifier)
		if qErr != nil {
			// Block this step. The App session is still valid and must be
			// able to report the failed instruction to its sender.
			return 0, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE)
		}
		if !valid {
			invPayload, _ := jsonMarshalNoEscape(map[string]any{
				"workSessionRef": ref,
				"epoch":          currentEpoch,
				"previousEpoch":  ledger.ReadSetEpoch,
				"generation":     ledger.Generation,
			})
			invEnv := &runtimev1.BodyOutboxEnvelope{
				OutboxId:            newID("outbox"),
				DeviceId:            deviceID,
				CapabilityNamespace: ns,
				WorkSessionRef:      ref,
				CommandKind:         runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_INVALIDATE_MEMORY,
				PayloadJson:         invPayload,
				CreatedAt:           formatRFC3339(now),
				AgentBinding:        agentBinding,
			}
			if err := s.store.EnqueueOutbox(stepCtx, accountID, invEnv, ""); err != nil {
				return 0, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			s.notifyOutboxSubscribers(accountID, invEnv.GetDeviceId(), ns, invEnv)
			return 0, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_MEMORY_INVALIDATED)
		}
		readSetEpoch = currentEpoch
	}

	pending, err := s.store.HasPendingTombstones(stepCtx, accountID, deviceID, ns, ref, agentBinding)
	if err != nil {
		return 0, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if pending {
		return 0, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_MEMORY_INVALIDATED)
	}
	return readSetEpoch, nil
}

func (s *Service) verifyStepLedgerContinuity(
	stepCtx context.Context,
	accountID, ref string,
	purpose runtimev1.BodyStepPurpose,
	ledger *ledgerRecord,
	issuedWindow []string,
	canonicalWorking, canonicalKeptTail []*runtimev1.BodyWorkingMessage,
) ([]string, []string, error) {
	// Single-anchor continuity check on EVERY step (normal inference AND compaction):
	// canonicalWorking[:ledger.LastCommittedCount] MUST match ledger.LastStepMAC!
	if ledger.LastStepMAC != "" && ledger.LastCommittedCount > 0 {
		if len(canonicalWorking) < ledger.LastCommittedCount {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
		}
		expectedPrefixMAC := s.computeHMAC([]byte(ref), canonicalizeMessagesBytes(canonicalWorking[:ledger.LastCommittedCount]))
		if !hmac.Equal([]byte(expectedPrefixMAC), []byte(ledger.LastStepMAC)) {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
		}
	}
	// Suffix authenticity beyond the cryptographically verified prefix:
	// - NEVER allow fabricated role=="assistant" messages appended by the Body!
	// - Every appended toolResult MUST reference a Runtime-issued call_id in issuedWindow
	//   that has NOT already been settled in a previous step or duplicated in this step.
	// - Every appended user message MUST identify and match an unconsumed NEW_INTENT
	//   outbox envelope for this account & work_session_ref.
	checkFrom := ledger.LastCommittedCount
	if checkFrom < 0 || checkFrom > len(canonicalWorking) {
		checkFrom = 0
	}
	seenSuffixToolCalls := make(map[string]struct{})
	var settledToolCallIDs, inputIDs []string
	seenInput := make(map[string]bool)
	for idx := checkFrom; idx < len(canonicalWorking); idx++ {
		msg := canonicalWorking[idx]
		role := strings.ToLower(strings.TrimSpace(msg.GetRole()))
		switch role {
		case "assistant":
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
		case "toolresult", "tool":
			callID := strings.TrimSpace(msg.GetToolCallId())
			if callID == "" || !containsString(issuedWindow, callID) {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			if _, dup := seenSuffixToolCalls[callID]; dup {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			alreadyCommitted, cErr := s.store.IsToolResultAlreadyCommitted(stepCtx, accountID, ref, callID)
			if cErr != nil {
				return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			if alreadyCommitted {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			seenSuffixToolCalls[callID] = struct{}{}
			settledToolCallIDs = append(settledToolCallIDs, callID)
		case "user":
			id := strings.TrimSpace(msg.GetOutboxId())
			if id == "" || seenInput[id] {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			text, validText := bodyInputContent(msg.GetContentJson())
			if !validText {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			valid, err := s.store.verifyOutboxInput(stepCtx, accountID, ref, id, text)
			if err != nil {
				return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			if !valid {
				return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
			}
			seenInput[id] = true
			inputIDs = append(inputIDs, id)
		}
	}
	// On COMPACTION, kept_tail_messages MUST be an exact suffix of canonicalWorking
	// so the Body can never smuggle fabricated messages into the post-compaction anchor!
	if purpose == runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_COMPACTION {
		if !isExactMessageSuffix(canonicalWorking, canonicalKeptTail) {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
		}
	}
	return settledToolCallIDs, inputIDs, nil
}

func (s *Service) buildStepLedgerCommit(
	ref string,
	isCompaction bool,
	ledger *ledgerRecord,
	issuedWindow []string,
	canonicalWorking, canonicalKeptTail []*runtimev1.BodyWorkingMessage,
	execResult BodyStepExecutionResult,
	allIssuedCalls []*runtimev1.BodyToolCall,
	readSetEpoch int64,
	budgetTokens uint32,
) ([]*runtimev1.BodyToolCall, *runtimev1.BodyStepDone, error) {
	var (
		stepMAC           string
		postCompactionMAC string
		compactionSummary string
		nextIssuedWindow  = issuedWindow
		commitIssuedCalls = allIssuedCalls
	)
	if isCompaction {
		summaryCanon := normalizeCompactionSummaryText(execResult.CompactionSummary)
		if summaryCanon == "" || len(allIssuedCalls) > 0 {
			return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		compactionSummary = summaryCanon
		commitIssuedCalls = nil
		encodedSummary, _ := jsonMarshalNoEscape(summaryCanon)
		summaryMsg := &runtimev1.BodyWorkingMessage{
			Role:        "user",
			ContentJson: encodedSummary,
		}
		postCompactionPrefix := make([]*runtimev1.BodyWorkingMessage, 0, 1+len(canonicalKeptTail))
		postCompactionPrefix = append(postCompactionPrefix, summaryMsg)
		postCompactionPrefix = append(postCompactionPrefix, canonicalKeptTail...)
		stepMAC = s.computeHMAC([]byte(ref), canonicalizeMessagesBytes(postCompactionPrefix))
		postCompactionMAC = stepMAC
		ledger.PostCompactionMAC = postCompactionMAC
		ledger.LastCommittedCount = len(postCompactionPrefix)
		ledger.CompactionCount++
	} else {
		nextIssuedWindow = appendIssuedToolCallIDs(issuedWindow, allIssuedCalls)
		// Single-anchor rolling MAC signs canonicalWorking PLUS the assistant
		// output emitted by this step so neither prior turns nor model output
		// (including issued tool calls) can be forged on subsequent steps.
		emittedAssistant := buildAssistantWorkingMessage(execResult.AssistantText, allIssuedCalls)
		committedAfter := make([]*runtimev1.BodyWorkingMessage, 0, len(canonicalWorking)+1)
		committedAfter = append(committedAfter, canonicalWorking...)
		committedAfter = append(committedAfter, emittedAssistant)
		stepMAC = s.computeHMAC([]byte(ref), canonicalizeMessagesBytes(committedAfter))
		ledger.PostCompactionMAC = ""
		ledger.LastCommittedCount = len(committedAfter)
	}
	issuedJSON, _ := json.Marshal(nextIssuedWindow)
	ledger.LastStepMAC = stepMAC
	ledger.IssuedToolCallIDsJSON = string(issuedJSON)
	ledger.ReadSetEpoch = readSetEpoch
	ledger.EffectiveContextBudgetTokens = budgetTokens
	ledger.UpdatedAt = formatRFC3339(s.now().UTC())

	doneMsg := &runtimev1.BodyStepDone{
		FinishReason:                 execResult.FinishReason,
		UsageInputTokens:             execResult.UsageInputTokens,
		UsageOutputTokens:            execResult.UsageOutputTokens,
		StepMac:                      stepMAC,
		CompactionSummary:            compactionSummary,
		PostCompactionMac:            postCompactionMAC,
		EffectiveContextBudgetTokens: budgetTokens,
	}
	return commitIssuedCalls, doneMsg, nil
}
