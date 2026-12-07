package runtimeagent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// Strictly package-private internal Runtime Agent event types, moved out of
// public proto/runtime/v1 so internal event log envelopes and details never
// pollute the public gRPC wire surface.

type agentEventType int32

const (
	agentEventTypeUnspecified  agentEventType = 0
	agentEventTypeLifecycle    agentEventType = 1
	agentEventTypeHook         agentEventType = 2
	agentEventTypeBudget       agentEventType = 3
	agentEventTypeState        agentEventType = 4
	agentEventTypePresentation agentEventType = 5
	agentEventTypeProactive    agentEventType = 6
)

var agentEventTypeName = map[agentEventType]string{
	agentEventTypeUnspecified:  "AGENT_EVENT_TYPE_UNSPECIFIED",
	agentEventTypeLifecycle:    "AGENT_EVENT_TYPE_LIFECYCLE",
	agentEventTypeHook:         "AGENT_EVENT_TYPE_HOOK",
	agentEventTypeBudget:       "AGENT_EVENT_TYPE_BUDGET",
	agentEventTypeState:        "AGENT_EVENT_TYPE_STATE",
	agentEventTypePresentation: "AGENT_EVENT_TYPE_PRESENTATION",
	agentEventTypeProactive:    "AGENT_EVENT_TYPE_PROACTIVE",
}

var agentEventTypeValue = invertEnumNames(agentEventTypeName)

func (x agentEventType) String() string {
	if name, ok := agentEventTypeName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type agentStateEventFamily int32

const (
	agentStateEventFamilyUnspecified           agentStateEventFamily = 0
	agentStateEventFamilyStatusTextChanged     agentStateEventFamily = 1
	agentStateEventFamilyExecutionStateChanged agentStateEventFamily = 2
	agentStateEventFamilyEmotionChanged        agentStateEventFamily = 3
	agentStateEventFamilyPostureChanged        agentStateEventFamily = 4
)

var agentStateEventFamilyName = map[agentStateEventFamily]string{
	agentStateEventFamilyUnspecified:           "AGENT_STATE_EVENT_FAMILY_UNSPECIFIED",
	agentStateEventFamilyStatusTextChanged:     "AGENT_STATE_EVENT_FAMILY_STATUS_TEXT_CHANGED",
	agentStateEventFamilyExecutionStateChanged: "AGENT_STATE_EVENT_FAMILY_EXECUTION_STATE_CHANGED",
	agentStateEventFamilyEmotionChanged:        "AGENT_STATE_EVENT_FAMILY_EMOTION_CHANGED",
	agentStateEventFamilyPostureChanged:        "AGENT_STATE_EVENT_FAMILY_POSTURE_CHANGED",
}

var agentStateEventFamilyValue = invertEnumNames(agentStateEventFamilyName)

func (x agentStateEventFamily) String() string {
	if name, ok := agentStateEventFamilyName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type hookTriggerFamily int32

const (
	hookTriggerFamilyUnspecified hookTriggerFamily = 0
	hookTriggerFamilyTime        hookTriggerFamily = 1
	hookTriggerFamilyEvent       hookTriggerFamily = 2
)

var hookTriggerFamilyName = map[hookTriggerFamily]string{
	hookTriggerFamilyUnspecified: "HOOK_TRIGGER_FAMILY_UNSPECIFIED",
	hookTriggerFamilyTime:        "HOOK_TRIGGER_FAMILY_TIME",
	hookTriggerFamilyEvent:       "HOOK_TRIGGER_FAMILY_EVENT",
}

var hookTriggerFamilyValue = invertEnumNames(hookTriggerFamilyName)

func (x hookTriggerFamily) String() string {
	if name, ok := hookTriggerFamilyName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type hookEffect int32

const (
	hookEffectUnspecified  hookEffect = 0
	hookEffectFollowUpTurn hookEffect = 1
)

var hookEffectName = map[hookEffect]string{
	hookEffectUnspecified:  "HOOK_EFFECT_UNSPECIFIED",
	hookEffectFollowUpTurn: "HOOK_EFFECT_FOLLOW_UP_TURN",
}

var hookEffectValue = invertEnumNames(hookEffectName)

func (x hookEffect) String() string {
	if name, ok := hookEffectName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type hookAdmissionState int32

const (
	hookAdmissionStateUnspecified hookAdmissionState = 0
	hookAdmissionStateProposed    hookAdmissionState = 1
	hookAdmissionStatePending     hookAdmissionState = 2
	hookAdmissionStateRejected    hookAdmissionState = 3
	hookAdmissionStateRunning     hookAdmissionState = 4
	hookAdmissionStateCompleted   hookAdmissionState = 5
	hookAdmissionStateFailed      hookAdmissionState = 6
	hookAdmissionStateCanceled    hookAdmissionState = 7
	hookAdmissionStateRescheduled hookAdmissionState = 8
)

var hookAdmissionStateName = map[hookAdmissionState]string{
	hookAdmissionStateUnspecified: "HOOK_ADMISSION_STATE_UNSPECIFIED",
	hookAdmissionStateProposed:    "HOOK_ADMISSION_STATE_PROPOSED",
	hookAdmissionStatePending:     "HOOK_ADMISSION_STATE_PENDING",
	hookAdmissionStateRejected:    "HOOK_ADMISSION_STATE_REJECTED",
	hookAdmissionStateRunning:     "HOOK_ADMISSION_STATE_RUNNING",
	hookAdmissionStateCompleted:   "HOOK_ADMISSION_STATE_COMPLETED",
	hookAdmissionStateFailed:      "HOOK_ADMISSION_STATE_FAILED",
	hookAdmissionStateCanceled:    "HOOK_ADMISSION_STATE_CANCELED",
	hookAdmissionStateRescheduled: "HOOK_ADMISSION_STATE_RESCHEDULED",
}

var hookAdmissionStateValue = invertEnumNames(hookAdmissionStateName)

func (x hookAdmissionState) String() string {
	if name, ok := hookAdmissionStateName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type agentPresentationEventFamily int32

const (
	agentPresentationEventFamilyUnspecified            agentPresentationEventFamily = 0
	agentPresentationEventFamilyActivityRequested      agentPresentationEventFamily = 1
	agentPresentationEventFamilyVoiceTimingReady       agentPresentationEventFamily = 7
	agentPresentationEventFamilyVoiceArtifactAvailable agentPresentationEventFamily = 8
	agentPresentationEventFamilyVoiceTimingTerminal    agentPresentationEventFamily = 9
)

var agentPresentationEventFamilyName = map[agentPresentationEventFamily]string{
	agentPresentationEventFamilyUnspecified:            "AGENT_PRESENTATION_EVENT_FAMILY_UNSPECIFIED",
	agentPresentationEventFamilyActivityRequested:      "AGENT_PRESENTATION_EVENT_FAMILY_ACTIVITY_REQUESTED",
	agentPresentationEventFamilyVoiceTimingReady:       "AGENT_PRESENTATION_EVENT_FAMILY_VOICE_TIMING_READY",
	agentPresentationEventFamilyVoiceArtifactAvailable: "AGENT_PRESENTATION_EVENT_FAMILY_VOICE_ARTIFACT_AVAILABLE",
	agentPresentationEventFamilyVoiceTimingTerminal:    "AGENT_PRESENTATION_EVENT_FAMILY_VOICE_TIMING_TERMINAL",
}

var agentPresentationEventFamilyValue = invertEnumNames(agentPresentationEventFamilyName)

func (x agentPresentationEventFamily) String() string {
	if name, ok := agentPresentationEventFamilyName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

type agentVoiceTimingPhase int32

const (
	agentVoiceTimingPhaseUnspecified agentVoiceTimingPhase = 0
	agentVoiceTimingPhaseActive      agentVoiceTimingPhase = 1
	agentVoiceTimingPhaseCompleted   agentVoiceTimingPhase = 2
	agentVoiceTimingPhaseFailed      agentVoiceTimingPhase = 3
	agentVoiceTimingPhaseInterrupted agentVoiceTimingPhase = 4
	agentVoiceTimingPhaseCanceled    agentVoiceTimingPhase = 5
)

var agentVoiceTimingPhaseName = map[agentVoiceTimingPhase]string{
	agentVoiceTimingPhaseUnspecified: "AGENT_VOICE_TIMING_PHASE_UNSPECIFIED",
	agentVoiceTimingPhaseActive:      "AGENT_VOICE_TIMING_PHASE_ACTIVE",
	agentVoiceTimingPhaseCompleted:   "AGENT_VOICE_TIMING_PHASE_COMPLETED",
	agentVoiceTimingPhaseFailed:      "AGENT_VOICE_TIMING_PHASE_FAILED",
	agentVoiceTimingPhaseInterrupted: "AGENT_VOICE_TIMING_PHASE_INTERRUPTED",
	agentVoiceTimingPhaseCanceled:    "AGENT_VOICE_TIMING_PHASE_CANCELED",
}

var agentVoiceTimingPhaseValue = invertEnumNames(agentVoiceTimingPhaseName)

func (x agentVoiceTimingPhase) String() string {
	if name, ok := agentVoiceTimingPhaseName[x]; ok {
		return name
	}
	return strconv.FormatInt(int64(x), 10)
}

func invertEnumNames[T ~int32](names map[T]string) map[string]T {
	out := make(map[string]T, len(names))
	for k, v := range names {
		out[v] = k
	}
	return out
}

// Hook trigger and intent internal structs.

type hookTriggerTimeDetail struct {
	Delay *durationpb.Duration
}

func (x *hookTriggerTimeDetail) GetDelay() *durationpb.Duration {
	if x != nil {
		return x.Delay
	}
	return nil
}

type hookTriggerEventUserIdleDetail struct {
	IdleFor *durationpb.Duration
}

func (x *hookTriggerEventUserIdleDetail) GetIdleFor() *durationpb.Duration {
	if x != nil {
		return x.IdleFor
	}
	return nil
}

type hookTriggerEventChatEndedDetail struct{}

type isHookTriggerDetail interface {
	isHookTriggerDetail()
}

type hookTriggerDetailTime struct {
	Time *hookTriggerTimeDetail
}

type hookTriggerDetailEventUserIdle struct {
	EventUserIdle *hookTriggerEventUserIdleDetail
}

type hookTriggerDetailEventChatEnded struct {
	EventChatEnded *hookTriggerEventChatEndedDetail
}

func (*hookTriggerDetailTime) isHookTriggerDetail()           {}
func (*hookTriggerDetailEventUserIdle) isHookTriggerDetail()  {}
func (*hookTriggerDetailEventChatEnded) isHookTriggerDetail() {}

type hookTriggerDetail struct {
	Detail isHookTriggerDetail
}

func (x *hookTriggerDetail) GetDetail() isHookTriggerDetail {
	if x != nil {
		return x.Detail
	}
	return nil
}

func (x *hookTriggerDetail) GetTime() *hookTriggerTimeDetail {
	if x != nil {
		if d, ok := x.Detail.(*hookTriggerDetailTime); ok && d != nil {
			return d.Time
		}
	}
	return nil
}

func (x *hookTriggerDetail) GetEventUserIdle() *hookTriggerEventUserIdleDetail {
	if x != nil {
		if d, ok := x.Detail.(*hookTriggerDetailEventUserIdle); ok && d != nil {
			return d.EventUserIdle
		}
	}
	return nil
}

func (x *hookTriggerDetail) GetEventChatEnded() *hookTriggerEventChatEndedDetail {
	if x != nil {
		if d, ok := x.Detail.(*hookTriggerDetailEventChatEnded); ok && d != nil {
			return d.EventChatEnded
		}
	}
	return nil
}

type hookIntent struct {
	IntentId             string
	AgentId              string
	ConversationAnchorId string
	OriginatingTurnId    string
	OriginatingStreamId  string
	TriggerFamily        hookTriggerFamily
	TriggerDetail        *hookTriggerDetail
	Effect               hookEffect
	AdmissionState       hookAdmissionState
	NotBefore            *timestamppb.Timestamp
	ExpiresAt            *timestamppb.Timestamp
	Reason               string
	PublicPurpose        string
}

func (x *hookIntent) GetIntentId() string {
	if x != nil {
		return x.IntentId
	}
	return ""
}

func (x *hookIntent) GetAgentId() string {
	if x != nil {
		return x.AgentId
	}
	return ""
}

func (x *hookIntent) GetConversationAnchorId() string {
	if x != nil {
		return x.ConversationAnchorId
	}
	return ""
}

func (x *hookIntent) GetOriginatingTurnId() string {
	if x != nil {
		return x.OriginatingTurnId
	}
	return ""
}

func (x *hookIntent) GetOriginatingStreamId() string {
	if x != nil {
		return x.OriginatingStreamId
	}
	return ""
}

func (x *hookIntent) GetTriggerFamily() hookTriggerFamily {
	if x != nil {
		return x.TriggerFamily
	}
	return hookTriggerFamilyUnspecified
}

func (x *hookIntent) GetTriggerDetail() *hookTriggerDetail {
	if x != nil {
		return x.TriggerDetail
	}
	return nil
}

func (x *hookIntent) GetEffect() hookEffect {
	if x != nil {
		return x.Effect
	}
	return hookEffectUnspecified
}

func (x *hookIntent) GetAdmissionState() hookAdmissionState {
	if x != nil {
		return x.AdmissionState
	}
	return hookAdmissionStateUnspecified
}

func (x *hookIntent) GetNotBefore() *timestamppb.Timestamp {
	if x != nil {
		return x.NotBefore
	}
	return nil
}

func (x *hookIntent) GetExpiresAt() *timestamppb.Timestamp {
	if x != nil {
		return x.ExpiresAt
	}
	return nil
}

func (x *hookIntent) GetReason() string {
	if x != nil {
		return x.Reason
	}
	return ""
}

func (x *hookIntent) GetPublicPurpose() string {
	if x != nil {
		return x.PublicPurpose
	}
	return ""
}

// Internal event detail structs.

type agentLifecycleEventDetail struct {
	PreviousStatus runtimev1.AgentLifecycleStatus
	CurrentStatus  runtimev1.AgentLifecycleStatus
}

func (x *agentLifecycleEventDetail) GetPreviousStatus() runtimev1.AgentLifecycleStatus {
	if x != nil {
		return x.PreviousStatus
	}
	return runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_UNSPECIFIED
}

func (x *agentLifecycleEventDetail) GetCurrentStatus() runtimev1.AgentLifecycleStatus {
	if x != nil {
		return x.CurrentStatus
	}
	return runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_UNSPECIFIED
}

type agentHookEventDetail struct {
	Family     hookAdmissionState
	Intent     *hookIntent
	ObservedAt *timestamppb.Timestamp
	ReasonCode runtimev1.ReasonCode
	Message    string
	Reason     string
}

func (x *agentHookEventDetail) GetFamily() hookAdmissionState {
	if x != nil {
		return x.Family
	}
	return hookAdmissionStateUnspecified
}

func (x *agentHookEventDetail) GetIntent() *hookIntent {
	if x != nil {
		return x.Intent
	}
	return nil
}

func (x *agentHookEventDetail) GetObservedAt() *timestamppb.Timestamp {
	if x != nil {
		return x.ObservedAt
	}
	return nil
}

func (x *agentHookEventDetail) GetReasonCode() runtimev1.ReasonCode {
	if x != nil {
		return x.ReasonCode
	}
	return runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
}

func (x *agentHookEventDetail) GetMessage() string {
	if x != nil {
		return x.Message
	}
	return ""
}

func (x *agentHookEventDetail) GetReason() string {
	if x != nil {
		return x.Reason
	}
	return ""
}

type agentBudgetEventDetail struct {
	BudgetExhausted bool
	RemainingTokens int64
	WindowStartedAt *timestamppb.Timestamp
}

func (x *agentBudgetEventDetail) GetBudgetExhausted() bool {
	if x != nil {
		return x.BudgetExhausted
	}
	return false
}

func (x *agentBudgetEventDetail) GetRemainingTokens() int64 {
	if x != nil {
		return x.RemainingTokens
	}
	return 0
}

func (x *agentBudgetEventDetail) GetWindowStartedAt() *timestamppb.Timestamp {
	if x != nil {
		return x.WindowStartedAt
	}
	return nil
}

type agentPostureProjection struct {
	ActionFamily  string
	InterruptMode string
}

func (x *agentPostureProjection) GetActionFamily() string {
	if x != nil {
		return x.ActionFamily
	}
	return ""
}

func (x *agentPostureProjection) GetInterruptMode() string {
	if x != nil {
		return x.InterruptMode
	}
	return ""
}

type agentStateEventDetail struct {
	Family                 agentStateEventFamily
	ConversationAnchorId   string
	OriginatingTurnId      string
	OriginatingStreamId    string
	CurrentStatusText      string
	PreviousStatusText     string
	HasPreviousStatusText  bool
	CurrentExecutionState  runtimev1.AgentExecutionState
	PreviousExecutionState runtimev1.AgentExecutionState
	CurrentEmotion         string
	PreviousEmotion        string
	EmotionSource          string
	CurrentPosture         *agentPostureProjection
	PreviousPosture        *agentPostureProjection
}

func (x *agentStateEventDetail) GetFamily() agentStateEventFamily {
	if x != nil {
		return x.Family
	}
	return agentStateEventFamilyUnspecified
}

func (x *agentStateEventDetail) GetConversationAnchorId() string {
	if x != nil {
		return x.ConversationAnchorId
	}
	return ""
}

func (x *agentStateEventDetail) GetOriginatingTurnId() string {
	if x != nil {
		return x.OriginatingTurnId
	}
	return ""
}

func (x *agentStateEventDetail) GetOriginatingStreamId() string {
	if x != nil {
		return x.OriginatingStreamId
	}
	return ""
}

func (x *agentStateEventDetail) GetCurrentStatusText() string {
	if x != nil {
		return x.CurrentStatusText
	}
	return ""
}

func (x *agentStateEventDetail) GetPreviousStatusText() string {
	if x != nil {
		return x.PreviousStatusText
	}
	return ""
}

func (x *agentStateEventDetail) GetHasPreviousStatusText() bool {
	if x != nil {
		return x.HasPreviousStatusText
	}
	return false
}

func (x *agentStateEventDetail) GetCurrentExecutionState() runtimev1.AgentExecutionState {
	if x != nil {
		return x.CurrentExecutionState
	}
	return runtimev1.AgentExecutionState_AGENT_EXECUTION_STATE_UNSPECIFIED
}

func (x *agentStateEventDetail) GetPreviousExecutionState() runtimev1.AgentExecutionState {
	if x != nil {
		return x.PreviousExecutionState
	}
	return runtimev1.AgentExecutionState_AGENT_EXECUTION_STATE_UNSPECIFIED
}

func (x *agentStateEventDetail) GetCurrentEmotion() string {
	if x != nil {
		return x.CurrentEmotion
	}
	return ""
}

func (x *agentStateEventDetail) GetPreviousEmotion() string {
	if x != nil {
		return x.PreviousEmotion
	}
	return ""
}

func (x *agentStateEventDetail) GetEmotionSource() string {
	if x != nil {
		return x.EmotionSource
	}
	return ""
}

func (x *agentStateEventDetail) GetCurrentPosture() *agentPostureProjection {
	if x != nil {
		return x.CurrentPosture
	}
	return nil
}

func (x *agentStateEventDetail) GetPreviousPosture() *agentPostureProjection {
	if x != nil {
		return x.PreviousPosture
	}
	return nil
}

type agentPresentationEventDetail struct {
	Family               agentPresentationEventFamily
	ConversationAnchorId string
	TurnId               string
	StreamId             string
	ActivityName         string
	ActivityCategory     string
	ActivityIntensity    string
	ActivitySource       string
	AudioArtifactId      string
	AudioMimeType        string
	MessageId            string
	ArtifactSequence     uint64
	ArtifactComplete     bool
	VoiceTimingPhase     agentVoiceTimingPhase
	TerminalReason       string
	Reason               string
	DurationMs           int64
	DeadlineOffsetMs     int64
}

func (x *agentPresentationEventDetail) GetFamily() agentPresentationEventFamily {
	if x != nil {
		return x.Family
	}
	return agentPresentationEventFamilyUnspecified
}

func (x *agentPresentationEventDetail) GetConversationAnchorId() string {
	if x != nil {
		return x.ConversationAnchorId
	}
	return ""
}

func (x *agentPresentationEventDetail) GetTurnId() string {
	if x != nil {
		return x.TurnId
	}
	return ""
}

func (x *agentPresentationEventDetail) GetStreamId() string {
	if x != nil {
		return x.StreamId
	}
	return ""
}

func (x *agentPresentationEventDetail) GetActivityName() string {
	if x != nil {
		return x.ActivityName
	}
	return ""
}

func (x *agentPresentationEventDetail) GetActivityCategory() string {
	if x != nil {
		return x.ActivityCategory
	}
	return ""
}

func (x *agentPresentationEventDetail) GetActivityIntensity() string {
	if x != nil {
		return x.ActivityIntensity
	}
	return ""
}

func (x *agentPresentationEventDetail) GetActivitySource() string {
	if x != nil {
		return x.ActivitySource
	}
	return ""
}

func (x *agentPresentationEventDetail) GetAudioArtifactId() string {
	if x != nil {
		return x.AudioArtifactId
	}
	return ""
}

func (x *agentPresentationEventDetail) GetAudioMimeType() string {
	if x != nil {
		return x.AudioMimeType
	}
	return ""
}

func (x *agentPresentationEventDetail) GetMessageId() string {
	if x != nil {
		return x.MessageId
	}
	return ""
}

func (x *agentPresentationEventDetail) GetArtifactSequence() uint64 {
	if x != nil {
		return x.ArtifactSequence
	}
	return 0
}

func (x *agentPresentationEventDetail) GetArtifactComplete() bool {
	if x != nil {
		return x.ArtifactComplete
	}
	return false
}

func (x *agentPresentationEventDetail) GetVoiceTimingPhase() agentVoiceTimingPhase {
	if x != nil {
		return x.VoiceTimingPhase
	}
	return agentVoiceTimingPhaseUnspecified
}

func (x *agentPresentationEventDetail) GetTerminalReason() string {
	if x != nil {
		return x.TerminalReason
	}
	return ""
}

func (x *agentPresentationEventDetail) GetReason() string {
	if x != nil {
		return x.Reason
	}
	return ""
}

func (x *agentPresentationEventDetail) GetDurationMs() int64 {
	if x != nil {
		return x.DurationMs
	}
	return 0
}

func (x *agentPresentationEventDetail) GetDeadlineOffsetMs() int64 {
	if x != nil {
		return x.DeadlineOffsetMs
	}
	return 0
}

// isAgentEventDetail wraps the internal Runtime Agent event detail union.
type isAgentEventDetail interface {
	isAgentEventDetail()
}

type agentEventLifecycle struct {
	Lifecycle *agentLifecycleEventDetail
}

type agentEventHook struct {
	Hook *agentHookEventDetail
}

type agentEventBudget struct {
	Budget *agentBudgetEventDetail
}

type agentEventState struct {
	State *agentStateEventDetail
}

type agentEventPresentation struct {
	Presentation *agentPresentationEventDetail
}

type agentEventProactive struct {
	Proactive *runtimev1.AgentProactiveEventDetail
}

func (*agentEventLifecycle) isAgentEventDetail()    {}
func (*agentEventHook) isAgentEventDetail()         {}
func (*agentEventBudget) isAgentEventDetail()       {}
func (*agentEventState) isAgentEventDetail()        {}
func (*agentEventPresentation) isAgentEventDetail() {}
func (*agentEventProactive) isAgentEventDetail()    {}

// agentEvent is the internal Runtime Agent event envelope persisted in the
// local event log and fanned out to in-process subscribers, never transported
// directly on public gRPC wire messages.
type agentEvent struct {
	EventType        agentEventType
	Sequence         uint64
	AgentId          string
	Timestamp        *timestamppb.Timestamp
	LocalAgentRef    string
	OwnerUserId      string
	RuntimeSourceRef string
	Detail           isAgentEventDetail
}

func (x *agentEvent) GetEventType() agentEventType {
	if x != nil {
		return x.EventType
	}
	return agentEventTypeUnspecified
}

func (x *agentEvent) GetSequence() uint64 {
	if x != nil {
		return x.Sequence
	}
	return 0
}

func (x *agentEvent) GetAgentId() string {
	if x != nil {
		return x.AgentId
	}
	return ""
}

func (x *agentEvent) GetTimestamp() *timestamppb.Timestamp {
	if x != nil {
		return x.Timestamp
	}
	return nil
}

func (x *agentEvent) GetLocalAgentRef() string {
	if x != nil {
		return x.LocalAgentRef
	}
	return ""
}

func (x *agentEvent) GetOwnerUserId() string {
	if x != nil {
		return x.OwnerUserId
	}
	return ""
}

func (x *agentEvent) GetRuntimeSourceRef() string {
	if x != nil {
		return x.RuntimeSourceRef
	}
	return ""
}

func (x *agentEvent) GetDetail() isAgentEventDetail {
	if x != nil {
		return x.Detail
	}
	return nil
}

func (x *agentEvent) GetLifecycle() *agentLifecycleEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventLifecycle); ok && d != nil {
			return d.Lifecycle
		}
	}
	return nil
}

func (x *agentEvent) GetHook() *agentHookEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventHook); ok && d != nil {
			return d.Hook
		}
	}
	return nil
}

func (x *agentEvent) GetBudget() *agentBudgetEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventBudget); ok && d != nil {
			return d.Budget
		}
	}
	return nil
}

func (x *agentEvent) GetState() *agentStateEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventState); ok && d != nil {
			return d.State
		}
	}
	return nil
}

func (x *agentEvent) GetPresentation() *agentPresentationEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventPresentation); ok && d != nil {
			return d.Presentation
		}
	}
	return nil
}

func (x *agentEvent) GetProactive() *runtimev1.AgentProactiveEventDetail {
	if x != nil {
		if d, ok := x.Detail.(*agentEventProactive); ok && d != nil {
			return d.Proactive
		}
	}
	return nil
}

// Canonical JSON encoding/decoding (single strict camelCase format, string
// enums and string 64-bit integers, zero legacy aliases or numeric fallbacks).

type agentEventJSONWire struct {
	EventType        string          `json:"eventType,omitempty"`
	Sequence         uint64          `json:"sequence,omitempty,string"`
	AgentId          string          `json:"agentId,omitempty"`
	Timestamp        json.RawMessage `json:"timestamp,omitempty"`
	LocalAgentRef    string          `json:"localAgentRef,omitempty"`
	OwnerUserId      string          `json:"ownerUserId,omitempty"`
	RuntimeSourceRef string          `json:"runtimeSourceRef,omitempty"`
	Lifecycle        json.RawMessage `json:"lifecycle,omitempty"`
	Hook             json.RawMessage `json:"hook,omitempty"`
	Budget           json.RawMessage `json:"budget,omitempty"`
	State            json.RawMessage `json:"state,omitempty"`
	Presentation     json.RawMessage `json:"presentation,omitempty"`
	Proactive        json.RawMessage `json:"proactive,omitempty"`
}

func marshalAgentEventJSON(event *agentEvent) ([]byte, error) {
	if event == nil {
		return []byte("{}"), nil
	}
	wire := agentEventJSONWire{
		Sequence:         event.Sequence,
		AgentId:          event.AgentId,
		LocalAgentRef:    event.LocalAgentRef,
		OwnerUserId:      event.OwnerUserId,
		RuntimeSourceRef: event.RuntimeSourceRef,
	}
	if event.EventType != agentEventTypeUnspecified {
		name, ok := agentEventTypeName[event.EventType]
		if !ok {
			return nil, fmt.Errorf("marshal agent event type: unknown value %d", event.EventType)
		}
		wire.EventType = name
	}
	if event.Timestamp != nil {
		raw, err := protojson.Marshal(event.Timestamp)
		if err != nil {
			return nil, fmt.Errorf("marshal agent event timestamp: %w", err)
		}
		wire.Timestamp = raw
	}
	switch detail := event.Detail.(type) {
	case nil:
	case *agentEventLifecycle:
		if detail != nil {
			raw, err := marshalAgentLifecycleEventDetailJSON(detail.Lifecycle)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event lifecycle detail: %w", err)
			}
			wire.Lifecycle = raw
		}
	case *agentEventHook:
		if detail != nil {
			raw, err := marshalAgentHookEventDetailJSON(detail.Hook)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event hook detail: %w", err)
			}
			wire.Hook = raw
		}
	case *agentEventBudget:
		if detail != nil {
			raw, err := marshalAgentBudgetEventDetailJSON(detail.Budget)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event budget detail: %w", err)
			}
			wire.Budget = raw
		}
	case *agentEventState:
		if detail != nil {
			raw, err := marshalAgentStateEventDetailJSON(detail.State)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event state detail: %w", err)
			}
			wire.State = raw
		}
	case *agentEventPresentation:
		if detail != nil {
			raw, err := marshalAgentPresentationEventDetailJSON(detail.Presentation)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event presentation detail: %w", err)
			}
			wire.Presentation = raw
		}
	case *agentEventProactive:
		if detail != nil {
			raw, err := marshalProtoMessageJSON(detail.Proactive)
			if err != nil {
				return nil, fmt.Errorf("marshal agent event proactive detail: %w", err)
			}
			wire.Proactive = raw
		}
	default:
		return nil, fmt.Errorf("marshal agent event: unsupported detail type %T", detail)
	}
	return json.Marshal(wire)
}

func marshalProtoMessageJSON(msg proto.Message) (json.RawMessage, error) {
	if msg == nil || !msg.ProtoReflect().IsValid() {
		return json.RawMessage("{}"), nil
	}
	raw, err := protojson.Marshal(msg)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(raw), nil
}

func unmarshalAgentEventJSON(data []byte, out *agentEvent) error {
	if out == nil {
		return fmt.Errorf("unmarshal agent event: target is nil")
	}
	fields, err := readStrictJSONObject(data, "agent event")
	if err != nil {
		return err
	}

	var parsed agentEvent
	hasDetail := false
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "eventType":
			eventType, err := parseEnumJSON(raw, agentEventTypeValue, "agentEventType")
			if err != nil {
				return fmt.Errorf("unmarshal agent event eventType: %w", err)
			}
			parsed.EventType = eventType
		case "sequence":
			seq, err := parseStrictUint64StringJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event sequence: %w", err)
			}
			parsed.Sequence = seq
		case "agentId":
			value, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event agentId: %w", err)
			}
			parsed.AgentId = value
		case "timestamp":
			ts, err := unmarshalTimestampJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event timestamp: %w", err)
			}
			parsed.Timestamp = ts
		case "localAgentRef":
			value, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event localAgentRef: %w", err)
			}
			parsed.LocalAgentRef = value
		case "ownerUserId":
			value, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event ownerUserId: %w", err)
			}
			parsed.OwnerUserId = value
		case "runtimeSourceRef":
			value, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event runtimeSourceRef: %w", err)
			}
			parsed.RuntimeSourceRef = value
		case "lifecycle", "hook", "budget", "state", "presentation", "proactive":
			if hasDetail {
				return fmt.Errorf("unmarshal agent event: multiple detail fields set")
			}
			detail, err := unmarshalAgentEventDetailJSON(key, raw)
			if err != nil {
				return fmt.Errorf("unmarshal agent event %s: %w", key, err)
			}
			parsed.Detail = detail
			hasDetail = true
		default:
			return fmt.Errorf("unmarshal agent event: unknown field %q", key)
		}
	}

	*out = parsed
	return nil
}

func unmarshalAgentEventDetailJSON(kind string, raw []byte) (isAgentEventDetail, error) {
	switch kind {
	case "lifecycle":
		detail, err := unmarshalAgentLifecycleEventDetailJSON(raw)
		if err != nil {
			return nil, err
		}
		return &agentEventLifecycle{Lifecycle: detail}, nil
	case "hook":
		detail, err := unmarshalAgentHookEventDetailJSON(raw)
		if err != nil {
			return nil, err
		}
		return &agentEventHook{Hook: detail}, nil
	case "budget":
		detail, err := unmarshalAgentBudgetEventDetailJSON(raw)
		if err != nil {
			return nil, err
		}
		return &agentEventBudget{Budget: detail}, nil
	case "state":
		detail, err := unmarshalAgentStateEventDetailJSON(raw)
		if err != nil {
			return nil, err
		}
		return &agentEventState{State: detail}, nil
	case "presentation":
		detail, err := unmarshalAgentPresentationEventDetailJSON(raw)
		if err != nil {
			return nil, err
		}
		return &agentEventPresentation{Presentation: detail}, nil
	case "proactive":
		detail := &runtimev1.AgentProactiveEventDetail{}
		if err := protojson.Unmarshal(raw, detail); err != nil {
			return nil, err
		}
		return &agentEventProactive{Proactive: detail}, nil
	default:
		return nil, fmt.Errorf("unsupported detail kind %q", kind)
	}
}

// Per-detail canonical JSON encoders and strict decoders.

type agentLifecycleEventDetailWire struct {
	PreviousStatus string `json:"previousStatus,omitempty"`
	CurrentStatus  string `json:"currentStatus,omitempty"`
}

func marshalAgentLifecycleEventDetailJSON(detail *agentLifecycleEventDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := agentLifecycleEventDetailWire{}
	if detail.PreviousStatus != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_UNSPECIFIED {
		name, ok := runtimev1.AgentLifecycleStatus_name[int32(detail.PreviousStatus)]
		if !ok {
			return nil, fmt.Errorf("unknown AgentLifecycleStatus %d", detail.PreviousStatus)
		}
		wire.PreviousStatus = name
	}
	if detail.CurrentStatus != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_UNSPECIFIED {
		name, ok := runtimev1.AgentLifecycleStatus_name[int32(detail.CurrentStatus)]
		if !ok {
			return nil, fmt.Errorf("unknown AgentLifecycleStatus %d", detail.CurrentStatus)
		}
		wire.CurrentStatus = name
	}
	return json.Marshal(wire)
}

func unmarshalAgentLifecycleEventDetailJSON(data []byte) (*agentLifecycleEventDetail, error) {
	fields, err := readStrictJSONObject(data, "agent lifecycle detail")
	if err != nil {
		return nil, err
	}
	out := &agentLifecycleEventDetail{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "previousStatus":
			v, err := parseProtoEnumJSON(raw, runtimev1.AgentLifecycleStatus_value, "AgentLifecycleStatus")
			if err != nil {
				return nil, fmt.Errorf("previousStatus: %w", err)
			}
			out.PreviousStatus = runtimev1.AgentLifecycleStatus(v)
		case "currentStatus":
			v, err := parseProtoEnumJSON(raw, runtimev1.AgentLifecycleStatus_value, "AgentLifecycleStatus")
			if err != nil {
				return nil, fmt.Errorf("currentStatus: %w", err)
			}
			out.CurrentStatus = runtimev1.AgentLifecycleStatus(v)
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

type hookTriggerTimeDetailWire struct {
	Delay json.RawMessage `json:"delay,omitempty"`
}

type hookTriggerEventUserIdleDetailWire struct {
	IdleFor json.RawMessage `json:"idleFor,omitempty"`
}

type hookTriggerDetailWire struct {
	Time           json.RawMessage `json:"time,omitempty"`
	EventUserIdle  json.RawMessage `json:"eventUserIdle,omitempty"`
	EventChatEnded json.RawMessage `json:"eventChatEnded,omitempty"`
}

type hookIntentWire struct {
	IntentId             string          `json:"intentId,omitempty"`
	AgentId              string          `json:"agentId,omitempty"`
	ConversationAnchorId string          `json:"conversationAnchorId,omitempty"`
	OriginatingTurnId    string          `json:"originatingTurnId,omitempty"`
	OriginatingStreamId  string          `json:"originatingStreamId,omitempty"`
	TriggerFamily        string          `json:"triggerFamily,omitempty"`
	TriggerDetail        json.RawMessage `json:"triggerDetail,omitempty"`
	Effect               string          `json:"effect,omitempty"`
	AdmissionState       string          `json:"admissionState,omitempty"`
	NotBefore            json.RawMessage `json:"notBefore,omitempty"`
	ExpiresAt            json.RawMessage `json:"expiresAt,omitempty"`
	Reason               string          `json:"reason,omitempty"`
	PublicPurpose        string          `json:"publicPurpose,omitempty"`
}

func marshalHookTriggerDetailJSON(detail *hookTriggerDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := hookTriggerDetailWire{}
	switch d := detail.Detail.(type) {
	case nil:
	case *hookTriggerDetailTime:
		var inner hookTriggerTimeDetailWire
		if d != nil && d.Time != nil && d.Time.Delay != nil {
			raw, err := protojson.Marshal(d.Time.Delay)
			if err != nil {
				return nil, fmt.Errorf("marshal hook trigger delay: %w", err)
			}
			inner.Delay = raw
		}
		raw, err := json.Marshal(inner)
		if err != nil {
			return nil, err
		}
		wire.Time = raw
	case *hookTriggerDetailEventUserIdle:
		var inner hookTriggerEventUserIdleDetailWire
		if d != nil && d.EventUserIdle != nil && d.EventUserIdle.IdleFor != nil {
			raw, err := protojson.Marshal(d.EventUserIdle.IdleFor)
			if err != nil {
				return nil, fmt.Errorf("marshal hook trigger idleFor: %w", err)
			}
			inner.IdleFor = raw
		}
		raw, err := json.Marshal(inner)
		if err != nil {
			return nil, err
		}
		wire.EventUserIdle = raw
	case *hookTriggerDetailEventChatEnded:
		wire.EventChatEnded = json.RawMessage("{}")
	default:
		return nil, fmt.Errorf("unsupported hook trigger detail %T", d)
	}
	return json.Marshal(wire)
}

func unmarshalHookTriggerDetailJSON(data []byte) (*hookTriggerDetail, error) {
	fields, err := readStrictJSONObject(data, "hook trigger detail")
	if err != nil {
		return nil, err
	}
	out := &hookTriggerDetail{}
	hasBranch := false
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		if hasBranch {
			return nil, fmt.Errorf("hook trigger detail: multiple branches set")
		}
		switch key {
		case "time":
			sub, err := readStrictJSONObject(raw, "hook trigger time detail")
			if err != nil {
				return nil, err
			}
			detail := &hookTriggerTimeDetail{}
			for sk, sv := range sub {
				if bytes.Equal(sv, []byte("null")) {
					continue
				}
				switch sk {
				case "delay":
					dur, err := unmarshalDurationJSON(sv)
					if err != nil {
						return nil, fmt.Errorf("delay: %w", err)
					}
					detail.Delay = dur
				default:
					return nil, fmt.Errorf("hook trigger time detail: unknown field %q", sk)
				}
			}
			out.Detail = &hookTriggerDetailTime{Time: detail}
			hasBranch = true
		case "eventUserIdle":
			sub, err := readStrictJSONObject(raw, "hook trigger eventUserIdle detail")
			if err != nil {
				return nil, err
			}
			detail := &hookTriggerEventUserIdleDetail{}
			for sk, sv := range sub {
				if bytes.Equal(sv, []byte("null")) {
					continue
				}
				switch sk {
				case "idleFor":
					dur, err := unmarshalDurationJSON(sv)
					if err != nil {
						return nil, fmt.Errorf("idleFor: %w", err)
					}
					detail.IdleFor = dur
				default:
					return nil, fmt.Errorf("hook trigger eventUserIdle detail: unknown field %q", sk)
				}
			}
			out.Detail = &hookTriggerDetailEventUserIdle{EventUserIdle: detail}
			hasBranch = true
		case "eventChatEnded":
			sub, err := readStrictJSONObject(raw, "hook trigger eventChatEnded detail")
			if err != nil {
				return nil, err
			}
			for sk := range sub {
				return nil, fmt.Errorf("hook trigger eventChatEnded detail: unknown field %q", sk)
			}
			out.Detail = &hookTriggerDetailEventChatEnded{EventChatEnded: &hookTriggerEventChatEndedDetail{}}
			hasBranch = true
		default:
			return nil, fmt.Errorf("hook trigger detail: unknown field %q", key)
		}
	}
	return out, nil
}

func marshalHookIntentJSON(intent *hookIntent) ([]byte, error) {
	if intent == nil {
		return []byte("{}"), nil
	}
	wire := hookIntentWire{
		IntentId:             intent.IntentId,
		AgentId:              intent.AgentId,
		ConversationAnchorId: intent.ConversationAnchorId,
		OriginatingTurnId:    intent.OriginatingTurnId,
		OriginatingStreamId:  intent.OriginatingStreamId,
		Reason:               intent.Reason,
		PublicPurpose:        intent.PublicPurpose,
	}
	if intent.TriggerFamily != hookTriggerFamilyUnspecified {
		name, ok := hookTriggerFamilyName[intent.TriggerFamily]
		if !ok {
			return nil, fmt.Errorf("unknown hookTriggerFamily %d", intent.TriggerFamily)
		}
		wire.TriggerFamily = name
	}
	if intent.TriggerDetail != nil {
		raw, err := marshalHookTriggerDetailJSON(intent.TriggerDetail)
		if err != nil {
			return nil, err
		}
		wire.TriggerDetail = raw
	}
	if intent.Effect != hookEffectUnspecified {
		name, ok := hookEffectName[intent.Effect]
		if !ok {
			return nil, fmt.Errorf("unknown hookEffect %d", intent.Effect)
		}
		wire.Effect = name
	}
	if intent.AdmissionState != hookAdmissionStateUnspecified {
		name, ok := hookAdmissionStateName[intent.AdmissionState]
		if !ok {
			return nil, fmt.Errorf("unknown hookAdmissionState %d", intent.AdmissionState)
		}
		wire.AdmissionState = name
	}
	if intent.NotBefore != nil {
		raw, err := protojson.Marshal(intent.NotBefore)
		if err != nil {
			return nil, fmt.Errorf("marshal hook intent notBefore: %w", err)
		}
		wire.NotBefore = raw
	}
	if intent.ExpiresAt != nil {
		raw, err := protojson.Marshal(intent.ExpiresAt)
		if err != nil {
			return nil, fmt.Errorf("marshal hook intent expiresAt: %w", err)
		}
		wire.ExpiresAt = raw
	}
	return json.Marshal(wire)
}

func unmarshalHookIntentJSON(data []byte, out *hookIntent) error {
	if out == nil {
		return fmt.Errorf("unmarshal hook intent: target is nil")
	}
	fields, err := readStrictJSONObject(data, "hook intent")
	if err != nil {
		return err
	}
	var parsed hookIntent
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "intentId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("intentId: %w", err)
			}
			parsed.IntentId = v
		case "agentId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("agentId: %w", err)
			}
			parsed.AgentId = v
		case "conversationAnchorId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("conversationAnchorId: %w", err)
			}
			parsed.ConversationAnchorId = v
		case "originatingTurnId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("originatingTurnId: %w", err)
			}
			parsed.OriginatingTurnId = v
		case "originatingStreamId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("originatingStreamId: %w", err)
			}
			parsed.OriginatingStreamId = v
		case "triggerFamily":
			v, err := parseEnumJSON(raw, hookTriggerFamilyValue, "hookTriggerFamily")
			if err != nil {
				return fmt.Errorf("triggerFamily: %w", err)
			}
			parsed.TriggerFamily = v
		case "triggerDetail":
			v, err := unmarshalHookTriggerDetailJSON(raw)
			if err != nil {
				return fmt.Errorf("triggerDetail: %w", err)
			}
			parsed.TriggerDetail = v
		case "effect":
			v, err := parseEnumJSON(raw, hookEffectValue, "hookEffect")
			if err != nil {
				return fmt.Errorf("effect: %w", err)
			}
			parsed.Effect = v
		case "admissionState":
			v, err := parseEnumJSON(raw, hookAdmissionStateValue, "hookAdmissionState")
			if err != nil {
				return fmt.Errorf("admissionState: %w", err)
			}
			parsed.AdmissionState = v
		case "notBefore":
			ts, err := unmarshalTimestampJSON(raw)
			if err != nil {
				return fmt.Errorf("notBefore: %w", err)
			}
			parsed.NotBefore = ts
		case "expiresAt":
			ts, err := unmarshalTimestampJSON(raw)
			if err != nil {
				return fmt.Errorf("expiresAt: %w", err)
			}
			parsed.ExpiresAt = ts
		case "reason":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("reason: %w", err)
			}
			parsed.Reason = v
		case "publicPurpose":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return fmt.Errorf("publicPurpose: %w", err)
			}
			parsed.PublicPurpose = v
		default:
			return fmt.Errorf("hook intent: unknown field %q", key)
		}
	}
	*out = parsed
	return nil
}

type agentHookEventDetailWire struct {
	Family     string          `json:"family,omitempty"`
	Intent     json.RawMessage `json:"intent,omitempty"`
	ObservedAt json.RawMessage `json:"observedAt,omitempty"`
	ReasonCode string          `json:"reasonCode,omitempty"`
	Message    string          `json:"message,omitempty"`
	Reason     string          `json:"reason,omitempty"`
}

func marshalAgentHookEventDetailJSON(detail *agentHookEventDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := agentHookEventDetailWire{
		Message: detail.Message,
		Reason:  detail.Reason,
	}
	if detail.Family != hookAdmissionStateUnspecified {
		name, ok := hookAdmissionStateName[detail.Family]
		if !ok {
			return nil, fmt.Errorf("unknown hookAdmissionState %d", detail.Family)
		}
		wire.Family = name
	}
	if detail.Intent != nil {
		raw, err := marshalHookIntentJSON(detail.Intent)
		if err != nil {
			return nil, err
		}
		wire.Intent = raw
	}
	if detail.ObservedAt != nil {
		raw, err := protojson.Marshal(detail.ObservedAt)
		if err != nil {
			return nil, fmt.Errorf("marshal hook observedAt: %w", err)
		}
		wire.ObservedAt = raw
	}
	if detail.ReasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		name, ok := runtimev1.ReasonCode_name[int32(detail.ReasonCode)]
		if !ok {
			return nil, fmt.Errorf("unknown ReasonCode %d", detail.ReasonCode)
		}
		wire.ReasonCode = name
	}
	return json.Marshal(wire)
}

func unmarshalAgentHookEventDetailJSON(data []byte) (*agentHookEventDetail, error) {
	fields, err := readStrictJSONObject(data, "agent hook detail")
	if err != nil {
		return nil, err
	}
	out := &agentHookEventDetail{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "family":
			v, err := parseEnumJSON(raw, hookAdmissionStateValue, "hookAdmissionState")
			if err != nil {
				return nil, fmt.Errorf("family: %w", err)
			}
			out.Family = v
		case "intent":
			intent := &hookIntent{}
			if err := unmarshalHookIntentJSON(raw, intent); err != nil {
				return nil, fmt.Errorf("intent: %w", err)
			}
			out.Intent = intent
		case "observedAt":
			ts, err := unmarshalTimestampJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("observedAt: %w", err)
			}
			out.ObservedAt = ts
		case "reasonCode":
			v, err := parseProtoEnumJSON(raw, runtimev1.ReasonCode_value, "ReasonCode")
			if err != nil {
				return nil, fmt.Errorf("reasonCode: %w", err)
			}
			out.ReasonCode = runtimev1.ReasonCode(v)
		case "message":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("message: %w", err)
			}
			out.Message = v
		case "reason":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("reason: %w", err)
			}
			out.Reason = v
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

type agentBudgetEventDetailWire struct {
	BudgetExhausted bool            `json:"budgetExhausted,omitempty"`
	RemainingTokens int64           `json:"remainingTokens,omitempty,string"`
	WindowStartedAt json.RawMessage `json:"windowStartedAt,omitempty"`
}

func marshalAgentBudgetEventDetailJSON(detail *agentBudgetEventDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := agentBudgetEventDetailWire{
		BudgetExhausted: detail.BudgetExhausted,
		RemainingTokens: detail.RemainingTokens,
	}
	if detail.WindowStartedAt != nil {
		raw, err := protojson.Marshal(detail.WindowStartedAt)
		if err != nil {
			return nil, fmt.Errorf("marshal budget windowStartedAt: %w", err)
		}
		wire.WindowStartedAt = raw
	}
	return json.Marshal(wire)
}

func unmarshalAgentBudgetEventDetailJSON(data []byte) (*agentBudgetEventDetail, error) {
	fields, err := readStrictJSONObject(data, "agent budget detail")
	if err != nil {
		return nil, err
	}
	out := &agentBudgetEventDetail{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "budgetExhausted":
			v, err := parseStrictBoolJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("budgetExhausted: %w", err)
			}
			out.BudgetExhausted = v
		case "remainingTokens":
			v, err := parseStrictInt64StringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("remainingTokens: %w", err)
			}
			out.RemainingTokens = v
		case "windowStartedAt":
			ts, err := unmarshalTimestampJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("windowStartedAt: %w", err)
			}
			out.WindowStartedAt = ts
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

type agentPostureProjectionWire struct {
	ActionFamily  string `json:"actionFamily,omitempty"`
	InterruptMode string `json:"interruptMode,omitempty"`
}

func marshalAgentPostureProjectionJSON(posture *agentPostureProjection) (json.RawMessage, error) {
	if posture == nil {
		return json.RawMessage("{}"), nil
	}
	return json.Marshal(agentPostureProjectionWire{
		ActionFamily:  posture.ActionFamily,
		InterruptMode: posture.InterruptMode,
	})
}

func unmarshalAgentPostureProjectionJSON(data []byte) (*agentPostureProjection, error) {
	fields, err := readStrictJSONObject(data, "agent posture projection")
	if err != nil {
		return nil, err
	}
	out := &agentPostureProjection{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "actionFamily":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("actionFamily: %w", err)
			}
			out.ActionFamily = v
		case "interruptMode":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("interruptMode: %w", err)
			}
			out.InterruptMode = v
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

type agentStateEventDetailWire struct {
	Family                 string          `json:"family,omitempty"`
	ConversationAnchorId   string          `json:"conversationAnchorId,omitempty"`
	OriginatingTurnId      string          `json:"originatingTurnId,omitempty"`
	OriginatingStreamId    string          `json:"originatingStreamId,omitempty"`
	CurrentStatusText      string          `json:"currentStatusText,omitempty"`
	PreviousStatusText     string          `json:"previousStatusText,omitempty"`
	HasPreviousStatusText  bool            `json:"hasPreviousStatusText,omitempty"`
	CurrentExecutionState  string          `json:"currentExecutionState,omitempty"`
	PreviousExecutionState string          `json:"previousExecutionState,omitempty"`
	CurrentEmotion         string          `json:"currentEmotion,omitempty"`
	PreviousEmotion        string          `json:"previousEmotion,omitempty"`
	EmotionSource          string          `json:"emotionSource,omitempty"`
	CurrentPosture         json.RawMessage `json:"currentPosture,omitempty"`
	PreviousPosture        json.RawMessage `json:"previousPosture,omitempty"`
}

func marshalAgentStateEventDetailJSON(detail *agentStateEventDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := agentStateEventDetailWire{
		ConversationAnchorId:  detail.ConversationAnchorId,
		OriginatingTurnId:     detail.OriginatingTurnId,
		OriginatingStreamId:   detail.OriginatingStreamId,
		CurrentStatusText:     detail.CurrentStatusText,
		PreviousStatusText:    detail.PreviousStatusText,
		HasPreviousStatusText: detail.HasPreviousStatusText,
		CurrentEmotion:        detail.CurrentEmotion,
		PreviousEmotion:       detail.PreviousEmotion,
		EmotionSource:         detail.EmotionSource,
	}
	if detail.Family != agentStateEventFamilyUnspecified {
		name, ok := agentStateEventFamilyName[detail.Family]
		if !ok {
			return nil, fmt.Errorf("unknown agentStateEventFamily %d", detail.Family)
		}
		wire.Family = name
	}
	if detail.CurrentExecutionState != runtimev1.AgentExecutionState_AGENT_EXECUTION_STATE_UNSPECIFIED {
		name, ok := runtimev1.AgentExecutionState_name[int32(detail.CurrentExecutionState)]
		if !ok {
			return nil, fmt.Errorf("unknown AgentExecutionState %d", detail.CurrentExecutionState)
		}
		wire.CurrentExecutionState = name
	}
	if detail.PreviousExecutionState != runtimev1.AgentExecutionState_AGENT_EXECUTION_STATE_UNSPECIFIED {
		name, ok := runtimev1.AgentExecutionState_name[int32(detail.PreviousExecutionState)]
		if !ok {
			return nil, fmt.Errorf("unknown AgentExecutionState %d", detail.PreviousExecutionState)
		}
		wire.PreviousExecutionState = name
	}
	if detail.CurrentPosture != nil {
		raw, err := marshalAgentPostureProjectionJSON(detail.CurrentPosture)
		if err != nil {
			return nil, err
		}
		wire.CurrentPosture = raw
	}
	if detail.PreviousPosture != nil {
		raw, err := marshalAgentPostureProjectionJSON(detail.PreviousPosture)
		if err != nil {
			return nil, err
		}
		wire.PreviousPosture = raw
	}
	return json.Marshal(wire)
}

func unmarshalAgentStateEventDetailJSON(data []byte) (*agentStateEventDetail, error) {
	fields, err := readStrictJSONObject(data, "agent state detail")
	if err != nil {
		return nil, err
	}
	out := &agentStateEventDetail{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "family":
			v, err := parseEnumJSON(raw, agentStateEventFamilyValue, "agentStateEventFamily")
			if err != nil {
				return nil, fmt.Errorf("family: %w", err)
			}
			out.Family = v
		case "conversationAnchorId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("conversationAnchorId: %w", err)
			}
			out.ConversationAnchorId = v
		case "originatingTurnId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("originatingTurnId: %w", err)
			}
			out.OriginatingTurnId = v
		case "originatingStreamId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("originatingStreamId: %w", err)
			}
			out.OriginatingStreamId = v
		case "currentStatusText":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("currentStatusText: %w", err)
			}
			out.CurrentStatusText = v
		case "previousStatusText":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("previousStatusText: %w", err)
			}
			out.PreviousStatusText = v
		case "hasPreviousStatusText":
			v, err := parseStrictBoolJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("hasPreviousStatusText: %w", err)
			}
			out.HasPreviousStatusText = v
		case "currentExecutionState":
			v, err := parseProtoEnumJSON(raw, runtimev1.AgentExecutionState_value, "AgentExecutionState")
			if err != nil {
				return nil, fmt.Errorf("currentExecutionState: %w", err)
			}
			out.CurrentExecutionState = runtimev1.AgentExecutionState(v)
		case "previousExecutionState":
			v, err := parseProtoEnumJSON(raw, runtimev1.AgentExecutionState_value, "AgentExecutionState")
			if err != nil {
				return nil, fmt.Errorf("previousExecutionState: %w", err)
			}
			out.PreviousExecutionState = runtimev1.AgentExecutionState(v)
		case "currentEmotion":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("currentEmotion: %w", err)
			}
			out.CurrentEmotion = v
		case "previousEmotion":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("previousEmotion: %w", err)
			}
			out.PreviousEmotion = v
		case "emotionSource":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("emotionSource: %w", err)
			}
			out.EmotionSource = v
		case "currentPosture":
			v, err := unmarshalAgentPostureProjectionJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("currentPosture: %w", err)
			}
			out.CurrentPosture = v
		case "previousPosture":
			v, err := unmarshalAgentPostureProjectionJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("previousPosture: %w", err)
			}
			out.PreviousPosture = v
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

type agentPresentationEventDetailWire struct {
	Family               string `json:"family,omitempty"`
	ConversationAnchorId string `json:"conversationAnchorId,omitempty"`
	TurnId               string `json:"turnId,omitempty"`
	StreamId             string `json:"streamId,omitempty"`
	ActivityName         string `json:"activityName,omitempty"`
	ActivityCategory     string `json:"activityCategory,omitempty"`
	ActivityIntensity    string `json:"activityIntensity,omitempty"`
	ActivitySource       string `json:"activitySource,omitempty"`
	AudioArtifactId      string `json:"audioArtifactId,omitempty"`
	AudioMimeType        string `json:"audioMimeType,omitempty"`
	MessageId            string `json:"messageId,omitempty"`
	ArtifactSequence     uint64 `json:"artifactSequence,omitempty,string"`
	ArtifactComplete     bool   `json:"artifactComplete,omitempty"`
	VoiceTimingPhase     string `json:"voiceTimingPhase,omitempty"`
	TerminalReason       string `json:"terminalReason,omitempty"`
	Reason               string `json:"reason,omitempty"`
	DurationMs           int64  `json:"durationMs,omitempty,string"`
	DeadlineOffsetMs     int64  `json:"deadlineOffsetMs,omitempty,string"`
}

func marshalAgentPresentationEventDetailJSON(detail *agentPresentationEventDetail) (json.RawMessage, error) {
	if detail == nil {
		return json.RawMessage("{}"), nil
	}
	wire := agentPresentationEventDetailWire{
		ConversationAnchorId: detail.ConversationAnchorId,
		TurnId:               detail.TurnId,
		StreamId:             detail.StreamId,
		ActivityName:         detail.ActivityName,
		ActivityCategory:     detail.ActivityCategory,
		ActivityIntensity:    detail.ActivityIntensity,
		ActivitySource:       detail.ActivitySource,
		AudioArtifactId:      detail.AudioArtifactId,
		AudioMimeType:        detail.AudioMimeType,
		MessageId:            detail.MessageId,
		ArtifactSequence:     detail.ArtifactSequence,
		ArtifactComplete:     detail.ArtifactComplete,
		TerminalReason:       detail.TerminalReason,
		Reason:               detail.Reason,
		DurationMs:           detail.DurationMs,
		DeadlineOffsetMs:     detail.DeadlineOffsetMs,
	}
	if detail.Family != agentPresentationEventFamilyUnspecified {
		name, ok := agentPresentationEventFamilyName[detail.Family]
		if !ok {
			return nil, fmt.Errorf("unknown agentPresentationEventFamily %d", detail.Family)
		}
		wire.Family = name
	}
	if detail.VoiceTimingPhase != agentVoiceTimingPhaseUnspecified {
		name, ok := agentVoiceTimingPhaseName[detail.VoiceTimingPhase]
		if !ok {
			return nil, fmt.Errorf("unknown agentVoiceTimingPhase %d", detail.VoiceTimingPhase)
		}
		wire.VoiceTimingPhase = name
	}
	return json.Marshal(wire)
}

func unmarshalAgentPresentationEventDetailJSON(data []byte) (*agentPresentationEventDetail, error) {
	fields, err := readStrictJSONObject(data, "agent presentation detail")
	if err != nil {
		return nil, err
	}
	out := &agentPresentationEventDetail{}
	for key, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			continue
		}
		switch key {
		case "family":
			v, err := parseEnumJSON(raw, agentPresentationEventFamilyValue, "agentPresentationEventFamily")
			if err != nil {
				return nil, fmt.Errorf("family: %w", err)
			}
			out.Family = v
		case "conversationAnchorId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("conversationAnchorId: %w", err)
			}
			out.ConversationAnchorId = v
		case "turnId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("turnId: %w", err)
			}
			out.TurnId = v
		case "streamId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("streamId: %w", err)
			}
			out.StreamId = v
		case "activityName":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("activityName: %w", err)
			}
			out.ActivityName = v
		case "activityCategory":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("activityCategory: %w", err)
			}
			out.ActivityCategory = v
		case "activityIntensity":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("activityIntensity: %w", err)
			}
			out.ActivityIntensity = v
		case "activitySource":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("activitySource: %w", err)
			}
			out.ActivitySource = v
		case "audioArtifactId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("audioArtifactId: %w", err)
			}
			out.AudioArtifactId = v
		case "audioMimeType":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("audioMimeType: %w", err)
			}
			out.AudioMimeType = v
		case "messageId":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("messageId: %w", err)
			}
			out.MessageId = v
		case "artifactSequence":
			v, err := parseStrictUint64StringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("artifactSequence: %w", err)
			}
			out.ArtifactSequence = v
		case "artifactComplete":
			v, err := parseStrictBoolJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("artifactComplete: %w", err)
			}
			out.ArtifactComplete = v
		case "voiceTimingPhase":
			v, err := parseEnumJSON(raw, agentVoiceTimingPhaseValue, "agentVoiceTimingPhase")
			if err != nil {
				return nil, fmt.Errorf("voiceTimingPhase: %w", err)
			}
			out.VoiceTimingPhase = v
		case "terminalReason":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("terminalReason: %w", err)
			}
			out.TerminalReason = v
		case "reason":
			v, err := parseStrictStringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("reason: %w", err)
			}
			out.Reason = v
		case "durationMs":
			v, err := parseStrictInt64StringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("durationMs: %w", err)
			}
			out.DurationMs = v
		case "deadlineOffsetMs":
			v, err := parseStrictInt64StringJSON(raw)
			if err != nil {
				return nil, fmt.Errorf("deadlineOffsetMs: %w", err)
			}
			out.DeadlineOffsetMs = v
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}
	return out, nil
}

// Strict JSON parsing primitives (zero compatibility aliases or numeric fallbacks).

func readStrictJSONObject(data []byte, label string) (map[string]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, fmt.Errorf("unmarshal %s: expected JSON object", label)
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	openTok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("unmarshal %s: %w", label, err)
	}
	if delim, ok := openTok.(json.Delim); !ok || delim != '{' {
		return nil, fmt.Errorf("unmarshal %s: expected JSON object", label)
	}
	fields := make(map[string]json.RawMessage)
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("unmarshal %s field name: %w", label, err)
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, fmt.Errorf("unmarshal %s: expected string field name", label)
		}
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return nil, fmt.Errorf("unmarshal %s field %q: %w", label, key, err)
		}
		if _, dup := fields[key]; dup {
			return nil, fmt.Errorf("unmarshal %s: duplicate field %q", label, key)
		}
		fields[key] = bytes.TrimSpace(raw)
	}
	closeTok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("unmarshal %s: %w", label, err)
	}
	if delim, ok := closeTok.(json.Delim); !ok || delim != '}' {
		return nil, fmt.Errorf("unmarshal %s: expected closing brace", label)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("unmarshal %s: unexpected trailing JSON token", label)
	}
	return fields, nil
}

func parseEnumJSON[T ~int32](raw []byte, lookup map[string]T, label string) (T, error) {
	var zero T
	if len(raw) == 0 || raw[0] != '"' {
		return zero, fmt.Errorf("expected canonical string %s", label)
	}
	var name string
	if err := json.Unmarshal(raw, &name); err != nil {
		return zero, err
	}
	value, ok := lookup[name]
	if !ok {
		return zero, fmt.Errorf("unknown %s %q", label, name)
	}
	return value, nil
}

func parseProtoEnumJSON(raw []byte, lookup map[string]int32, label string) (int32, error) {
	if len(raw) == 0 || raw[0] != '"' {
		return 0, fmt.Errorf("expected canonical string %s", label)
	}
	var name string
	if err := json.Unmarshal(raw, &name); err != nil {
		return 0, err
	}
	value, ok := lookup[name]
	if !ok {
		return 0, fmt.Errorf("unknown %s %q", label, name)
	}
	return value, nil
}

func parseStrictUint64StringJSON(raw []byte) (uint64, error) {
	if len(raw) == 0 || raw[0] != '"' {
		return 0, fmt.Errorf("expected JSON string uint64")
	}
	var text string
	if err := json.Unmarshal(raw, &text); err != nil {
		return 0, err
	}
	return strconv.ParseUint(text, 10, 64)
}

func parseStrictInt64StringJSON(raw []byte) (int64, error) {
	if len(raw) == 0 || raw[0] != '"' {
		return 0, fmt.Errorf("expected JSON string int64")
	}
	var text string
	if err := json.Unmarshal(raw, &text); err != nil {
		return 0, err
	}
	return strconv.ParseInt(text, 10, 64)
}

func parseStrictStringJSON(raw []byte) (string, error) {
	if len(raw) == 0 || raw[0] != '"' {
		return "", fmt.Errorf("expected JSON string")
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", err
	}
	return value, nil
}

func parseStrictBoolJSON(raw []byte) (bool, error) {
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return false, err
	}
	return value, nil
}

func unmarshalTimestampJSON(raw []byte) (*timestamppb.Timestamp, error) {
	ts := &timestamppb.Timestamp{}
	if err := protojson.Unmarshal(raw, ts); err != nil {
		return nil, err
	}
	return ts, nil
}

func unmarshalDurationJSON(raw []byte) (*durationpb.Duration, error) {
	dur := &durationpb.Duration{}
	if err := protojson.Unmarshal(raw, dur); err != nil {
		return nil, err
	}
	return dur, nil
}

// Deep cloning and structural equality helpers.

func cloneDuration(input *durationpb.Duration) *durationpb.Duration {
	if input == nil {
		return nil
	}
	cloned, _ := proto.Clone(input).(*durationpb.Duration)
	return cloned
}

func cloneHookTriggerDetail(input *hookTriggerDetail) *hookTriggerDetail {
	if input == nil {
		return nil
	}
	out := &hookTriggerDetail{}
	switch d := input.Detail.(type) {
	case *hookTriggerDetailTime:
		if d != nil {
			var t *hookTriggerTimeDetail
			if d.Time != nil {
				t = &hookTriggerTimeDetail{Delay: cloneDuration(d.Time.Delay)}
			}
			out.Detail = &hookTriggerDetailTime{Time: t}
		}
	case *hookTriggerDetailEventUserIdle:
		if d != nil {
			var u *hookTriggerEventUserIdleDetail
			if d.EventUserIdle != nil {
				u = &hookTriggerEventUserIdleDetail{IdleFor: cloneDuration(d.EventUserIdle.IdleFor)}
			}
			out.Detail = &hookTriggerDetailEventUserIdle{EventUserIdle: u}
		}
	case *hookTriggerDetailEventChatEnded:
		if d != nil {
			var c *hookTriggerEventChatEndedDetail
			if d.EventChatEnded != nil {
				c = &hookTriggerEventChatEndedDetail{}
			}
			out.Detail = &hookTriggerDetailEventChatEnded{EventChatEnded: c}
		}
	}
	return out
}

func cloneHookIntent(input *hookIntent) *hookIntent {
	if input == nil {
		return nil
	}
	return &hookIntent{
		IntentId:             input.IntentId,
		AgentId:              input.AgentId,
		ConversationAnchorId: input.ConversationAnchorId,
		OriginatingTurnId:    input.OriginatingTurnId,
		OriginatingStreamId:  input.OriginatingStreamId,
		TriggerFamily:        input.TriggerFamily,
		TriggerDetail:        cloneHookTriggerDetail(input.TriggerDetail),
		Effect:               input.Effect,
		AdmissionState:       input.AdmissionState,
		NotBefore:            cloneTimestamp(input.NotBefore),
		ExpiresAt:            cloneTimestamp(input.ExpiresAt),
		Reason:               input.Reason,
		PublicPurpose:        input.PublicPurpose,
	}
}

func cloneAgentEvent(input *agentEvent) *agentEvent {
	if input == nil {
		return nil
	}
	out := &agentEvent{
		EventType:        input.EventType,
		Sequence:         input.Sequence,
		AgentId:          input.AgentId,
		Timestamp:        cloneTimestamp(input.Timestamp),
		LocalAgentRef:    input.LocalAgentRef,
		OwnerUserId:      input.OwnerUserId,
		RuntimeSourceRef: input.RuntimeSourceRef,
	}
	switch detail := input.Detail.(type) {
	case *agentEventLifecycle:
		if detail != nil {
			var cloned *agentLifecycleEventDetail
			if detail.Lifecycle != nil {
				c := *detail.Lifecycle
				cloned = &c
			}
			out.Detail = &agentEventLifecycle{Lifecycle: cloned}
		}
	case *agentEventHook:
		if detail != nil {
			var cloned *agentHookEventDetail
			if detail.Hook != nil {
				cloned = &agentHookEventDetail{
					Family:     detail.Hook.Family,
					Intent:     cloneHookIntent(detail.Hook.Intent),
					ObservedAt: cloneTimestamp(detail.Hook.ObservedAt),
					ReasonCode: detail.Hook.ReasonCode,
					Message:    detail.Hook.Message,
					Reason:     detail.Hook.Reason,
				}
			}
			out.Detail = &agentEventHook{Hook: cloned}
		}
	case *agentEventBudget:
		if detail != nil {
			var cloned *agentBudgetEventDetail
			if detail.Budget != nil {
				cloned = &agentBudgetEventDetail{
					BudgetExhausted: detail.Budget.BudgetExhausted,
					RemainingTokens: detail.Budget.RemainingTokens,
					WindowStartedAt: cloneTimestamp(detail.Budget.WindowStartedAt),
				}
			}
			out.Detail = &agentEventBudget{Budget: cloned}
		}
	case *agentEventState:
		if detail != nil {
			var cloned *agentStateEventDetail
			if detail.State != nil {
				c := *detail.State
				c.CurrentPosture = clonePostureProjection(detail.State.CurrentPosture)
				c.PreviousPosture = clonePostureProjection(detail.State.PreviousPosture)
				cloned = &c
			}
			out.Detail = &agentEventState{State: cloned}
		}
	case *agentEventPresentation:
		if detail != nil {
			var cloned *agentPresentationEventDetail
			if detail.Presentation != nil {
				c := *detail.Presentation
				cloned = &c
			}
			out.Detail = &agentEventPresentation{Presentation: cloned}
		}
	case *agentEventProactive:
		if detail != nil {
			var cloned *runtimev1.AgentProactiveEventDetail
			if detail.Proactive != nil {
				cloned, _ = proto.Clone(detail.Proactive).(*runtimev1.AgentProactiveEventDetail)
			}
			out.Detail = &agentEventProactive{Proactive: cloned}
		}
	}
	return out
}

func cloneAgentEvents(input []*agentEvent) []*agentEvent {
	out := make([]*agentEvent, 0, len(input))
	for _, event := range input {
		out = append(out, cloneAgentEvent(event))
	}
	return out
}

func hookTriggerDetailsEqual(a, b *hookTriggerDetail) bool {
	if a == nil || b == nil {
		return a == b
	}
	if a.Detail == nil || b.Detail == nil {
		return a.Detail == b.Detail
	}
	switch left := a.Detail.(type) {
	case *hookTriggerDetailTime:
		right, ok := b.Detail.(*hookTriggerDetailTime)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.Time == nil || right.Time == nil {
			return left.Time == right.Time
		}
		return proto.Equal(left.Time.Delay, right.Time.Delay)
	case *hookTriggerDetailEventUserIdle:
		right, ok := b.Detail.(*hookTriggerDetailEventUserIdle)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.EventUserIdle == nil || right.EventUserIdle == nil {
			return left.EventUserIdle == right.EventUserIdle
		}
		return proto.Equal(left.EventUserIdle.IdleFor, right.EventUserIdle.IdleFor)
	case *hookTriggerDetailEventChatEnded:
		right, ok := b.Detail.(*hookTriggerDetailEventChatEnded)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		return (left.EventChatEnded == nil) == (right.EventChatEnded == nil)
	default:
		return false
	}
}

func hookIntentsEqual(a, b *hookIntent) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.IntentId == b.IntentId &&
		a.AgentId == b.AgentId &&
		a.ConversationAnchorId == b.ConversationAnchorId &&
		a.OriginatingTurnId == b.OriginatingTurnId &&
		a.OriginatingStreamId == b.OriginatingStreamId &&
		a.TriggerFamily == b.TriggerFamily &&
		hookTriggerDetailsEqual(a.TriggerDetail, b.TriggerDetail) &&
		a.Effect == b.Effect &&
		a.AdmissionState == b.AdmissionState &&
		proto.Equal(a.NotBefore, b.NotBefore) &&
		proto.Equal(a.ExpiresAt, b.ExpiresAt) &&
		a.Reason == b.Reason &&
		a.PublicPurpose == b.PublicPurpose
}

func postureProjectionsEqual(a, b *agentPostureProjection) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func agentEventsEqual(a, b *agentEvent) bool {
	if a == nil || b == nil {
		return a == b
	}
	if a.EventType != b.EventType ||
		a.Sequence != b.Sequence ||
		a.AgentId != b.AgentId ||
		a.LocalAgentRef != b.LocalAgentRef ||
		a.OwnerUserId != b.OwnerUserId ||
		a.RuntimeSourceRef != b.RuntimeSourceRef ||
		!proto.Equal(a.Timestamp, b.Timestamp) {
		return false
	}
	return agentEventDetailsEqual(a.Detail, b.Detail)
}

func agentEventDetailsEqual(a, b isAgentEventDetail) bool {
	if a == nil || b == nil {
		return a == b
	}
	switch left := a.(type) {
	case *agentEventLifecycle:
		right, ok := b.(*agentEventLifecycle)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.Lifecycle == nil || right.Lifecycle == nil {
			return left.Lifecycle == right.Lifecycle
		}
		return *left.Lifecycle == *right.Lifecycle
	case *agentEventHook:
		right, ok := b.(*agentEventHook)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.Hook == nil || right.Hook == nil {
			return left.Hook == right.Hook
		}
		return left.Hook.Family == right.Hook.Family &&
			hookIntentsEqual(left.Hook.Intent, right.Hook.Intent) &&
			proto.Equal(left.Hook.ObservedAt, right.Hook.ObservedAt) &&
			left.Hook.ReasonCode == right.Hook.ReasonCode &&
			left.Hook.Message == right.Hook.Message &&
			left.Hook.Reason == right.Hook.Reason
	case *agentEventBudget:
		right, ok := b.(*agentEventBudget)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.Budget == nil || right.Budget == nil {
			return left.Budget == right.Budget
		}
		return left.Budget.BudgetExhausted == right.Budget.BudgetExhausted &&
			left.Budget.RemainingTokens == right.Budget.RemainingTokens &&
			proto.Equal(left.Budget.WindowStartedAt, right.Budget.WindowStartedAt)
	case *agentEventState:
		right, ok := b.(*agentEventState)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.State == nil || right.State == nil {
			return left.State == right.State
		}
		return left.State.Family == right.State.Family &&
			left.State.ConversationAnchorId == right.State.ConversationAnchorId &&
			left.State.OriginatingTurnId == right.State.OriginatingTurnId &&
			left.State.OriginatingStreamId == right.State.OriginatingStreamId &&
			left.State.CurrentStatusText == right.State.CurrentStatusText &&
			left.State.PreviousStatusText == right.State.PreviousStatusText &&
			left.State.HasPreviousStatusText == right.State.HasPreviousStatusText &&
			left.State.CurrentExecutionState == right.State.CurrentExecutionState &&
			left.State.PreviousExecutionState == right.State.PreviousExecutionState &&
			left.State.CurrentEmotion == right.State.CurrentEmotion &&
			left.State.PreviousEmotion == right.State.PreviousEmotion &&
			left.State.EmotionSource == right.State.EmotionSource &&
			postureProjectionsEqual(left.State.CurrentPosture, right.State.CurrentPosture) &&
			postureProjectionsEqual(left.State.PreviousPosture, right.State.PreviousPosture)
	case *agentEventPresentation:
		right, ok := b.(*agentEventPresentation)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		if left.Presentation == nil || right.Presentation == nil {
			return left.Presentation == right.Presentation
		}
		return *left.Presentation == *right.Presentation
	case *agentEventProactive:
		right, ok := b.(*agentEventProactive)
		if !ok || left == nil || right == nil {
			return ok && left == right
		}
		return proto.Equal(left.Proactive, right.Proactive)
	default:
		return false
	}
}
