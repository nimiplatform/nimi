package runtimeagent

import (
	"fmt"
	"strings"
	"time"

	"google.golang.org/protobuf/types/known/durationpb"
)

func publicChatAPMLHookOperation(hook publicChatAPMLHookDraft) string {
	if hook.triggerFamily == "event" {
		return "assistant.turn.hook"
	}
	return "assistant.turn.schedule"
}

func publicChatHookIntentFromAction(action *publicChatStructuredAction, agentID string) (*hookIntent, error) {
	if action == nil {
		return nil, nil
	}
	if action.Modality != "follow-up-turn" {
		return nil, nil
	}
	intent := &hookIntent{
		IntentId:             strings.TrimSpace(action.ActionID),
		AgentId:              strings.TrimSpace(agentID),
		Effect:               hookEffectFollowUpTurn,
		AdmissionState:       hookAdmissionStateProposed,
		Reason:               strings.TrimSpace(action.PromptPayload.PromptText),
		ConversationAnchorId: "",
		OriginatingTurnId:    "",
		OriginatingStreamId:  "",
	}
	switch action.PromptPayload.TriggerFamily {
	case "", "time":
		intent.TriggerFamily = hookTriggerFamilyTime
		intent.TriggerDetail = &hookTriggerDetail{Detail: &hookTriggerDetailTime{Time: &hookTriggerTimeDetail{Delay: durationpb.New(time.Duration(action.PromptPayload.DelayMs) * time.Millisecond)}}}
	case "event":
		intent.TriggerFamily = hookTriggerFamilyEvent
		switch action.PromptPayload.TriggerEvent {
		case "user-idle":
			intent.TriggerDetail = &hookTriggerDetail{Detail: &hookTriggerDetailEventUserIdle{EventUserIdle: &hookTriggerEventUserIdleDetail{IdleFor: durationpb.New(time.Duration(action.PromptPayload.IdleMs) * time.Millisecond)}}}
		case "chat-ended":
			intent.TriggerDetail = &hookTriggerDetail{Detail: &hookTriggerDetailEventChatEnded{EventChatEnded: &hookTriggerEventChatEndedDetail{}}}
		default:
			return nil, fmt.Errorf("APML event-hook trigger is invalid")
		}
	default:
		return nil, fmt.Errorf("APML hook trigger family is invalid")
	}
	if err := validateHookIntent(intent); err != nil {
		return nil, err
	}
	return intent, nil
}
