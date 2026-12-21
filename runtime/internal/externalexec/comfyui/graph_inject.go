// Package comfyui implements the native ComfyUI Server (comfyui_server) and
// Comfy API v2 (comfy_api_v2) ExternalExecutor adapters, sharing one frozen
// workflow graph injector, 64-bit seed resolver, dependency analyzer, and
// image artifact validator without duplicating business logic across dialects.
package comfyui

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

const (
	// DefaultMaxArtifactBytes caps a single downloaded ComfyUI image artifact.
	// Well within RuntimeArtifact's 8 GiB streaming custody limit while preventing
	// unbounded remote payloads.
	DefaultMaxArtifactBytes int64 = 256 * 1024 * 1024

	// DefaultMaxVideoArtifactBytes caps a single downloaded ComfyUI video artifact
	// (matching services/ai maxExternalMediaOutputArtifactBytes = 512 MiB).
	DefaultMaxVideoArtifactBytes int64 = 512 * 1024 * 1024

	maxWorkflowJSONBytes = 4 * 1024 * 1024
	maxErrorBodyBytes    = 16 * 1024
)

var (
	// ErrSubmissionOutcomeUnknown reports that a remote job submission request may
	// have been accepted by the external service, so the caller MUST keep the job
	// in RUNNING + SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN while alive and MUST NOT
	// mint a new Idempotency-Key or replay creation.
	ErrSubmissionOutcomeUnknown = errors.New("comfyui: remote submission outcome is unknown")

	// ErrIdempotencyKeyReuse reports an HTTP 422 idempotency_key_reuse response
	// from Comfy API v2. It always implies ErrSubmissionOutcomeUnknown.
	ErrIdempotencyKeyReuse = errors.New("comfyui: remote reported idempotency_key_reuse")

	// ErrMissingNodeClasses reports that ComfyUI /object_info is missing one or
	// more node classes required by the frozen workflow graph.
	ErrMissingNodeClasses = errors.New("comfyui: missing required node classes")

	// ErrArtifactTooLarge reports that a downloaded artifact exceeded its byte budget.
	ErrArtifactTooLarge = errors.New("comfyui: downloaded artifact exceeded maximum byte budget")

	// ErrInvalidImageArtifact reports that downloaded bytes were empty or did not
	// match supported PNG, JPEG, WebP, or GIF image magic bytes.
	ErrInvalidImageArtifact = errors.New("comfyui: downloaded artifact is not a valid image")
)

// SubmissionError carries structured submission failure metadata so services/ai
// can distinguish NOT_DISPATCHED, REJECTED, and UNKNOWN outcomes cleanly.
type SubmissionError struct {
	Outcome             runtimev1.ScenarioJobSubmissionOutcome
	ReasonCode          runtimev1.ReasonCode
	IdempotencyKeyReuse bool
	Detail              string
	Cause               error
}

func (e *SubmissionError) Error() string {
	if e == nil {
		return ""
	}
	if e.Detail != "" {
		return e.Detail
	}
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return "comfyui submission failed"
}

func (e *SubmissionError) Unwrap() []error {
	if e == nil {
		return nil
	}
	out := make([]error, 0, 3)
	if e.Outcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN {
		out = append(out, ErrSubmissionOutcomeUnknown)
	}
	if e.IdempotencyKeyReuse {
		out = append(out, ErrIdempotencyKeyReuse)
	}
	if e.Cause != nil {
		out = append(out, e.Cause)
	}
	return out
}

// IsSubmissionOutcomeUnknown reports whether err represents an uncertain remote
// submission outcome that must never be replayed under a new Idempotency-Key.
func IsSubmissionOutcomeUnknown(err error) bool {
	return errors.Is(err, ErrSubmissionOutcomeUnknown)
}

// MissingNodeClassesError lists the exact ComfyUI node classes absent from
// GET /object_info during pre-dispatch preflight.
type MissingNodeClassesError struct {
	Missing []string
}

func (e *MissingNodeClassesError) Error() string {
	if e == nil || len(e.Missing) == 0 {
		return ErrMissingNodeClasses.Error()
	}
	return fmt.Sprintf("missing required ComfyUI node classes: %s", strings.Join(e.Missing, ", "))
}

func (e *MissingNodeClassesError) Unwrap() error {
	return ErrMissingNodeClasses
}

// SafePublicDetail returns a consumer-safe diagnostic containing only the
// missing ComfyUI node class names (never URLs, IPs, tokens, or raw graphs).
func (e *MissingNodeClassesError) SafePublicDetail() string {
	return e.Error()
}

// ParameterValues carries typed logical parameter values to inject into a
// ComfyWorkflowTemplate strictly at declared input_bindings.
// For ComfyValueInt64 bindings, callers MUST supply integer types (int64, int,
// int32, uint64, *int64, or json.Number) — float64/float32 are rejected so
// 64-bit seeds never lose precision above 2^53.
type ParameterValues map[string]any

// InjectOptions configures optional deterministic randomness and input.image
// validation when building a frozen ComfyUI API graph.
type InjectOptions struct {
	// RandomSeedFunc generates a non-negative 64-bit integer seed when an int64
	// binding has RandomizeWhenOmitted=true and the parameter is omitted.
	// When nil, crypto/rand is used.
	RandomSeedFunc func() (int64, error)
	// RequireInputImage indicates that the caller's request carries an input.image
	// artifact (even if the remote server filename/asset_id will be injected after
	// upload at dispatch time).
	RequireInputImage bool
	// DeferredMediaSlots lists canonical (role, media_kind, ordinal) media slots
	// whose values will be uploaded and injected at dispatch time via
	// InjectUploadedMediaRefs rather than supplied inline to BuildFrozenGraph.
	DeferredMediaSlots []externalexec.ComfyMediaSlotKey
}

// FrozenGraphResult carries the deep-copied, parameter-and-seed-injected ComfyUI
// API graph JSON and the exact resolved 64-bit seed when a seed binding applied.
type FrozenGraphResult struct {
	FrozenAPIPromptJSON string
	ResolvedSeed        *int64
	RequiredNodeClasses []string
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// BuildFrozenGraph deep-copies tpl.APIPromptJSON, validates supported_features
// (including pre-dispatch rejection of input.image requests for targets without
// an image_ref binding and input.image declaration), injects validated parameters
// strictly at declared input_bindings, resolves explicit 0 / 64-bit integer /
// once-generated random seeds without float64 conversion, and returns the frozen
// API prompt JSON preserving full 64-bit integer precision.
func BuildFrozenGraph(
	tpl externalexec.ComfyWorkflowTemplate,
	supportedFeatures []string,
	params ParameterValues,
	opts InjectOptions,
) (FrozenGraphResult, error) {
	nodes, requiredClasses, err := parseComfyPromptGraph(tpl.APIPromptJSON)
	if err != nil {
		return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "invalid ComfyUI workflow graph template"},
		)
	}

	if err := validateBindingsAgainstGraph(nodes, tpl.InputBindings, tpl.OutputBindings); err != nil {
		return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "invalid ComfyUI workflow bindings"},
		)
	}

	scalarBindingsByField := make(map[string][]externalexec.ComfyInputBinding, len(tpl.InputBindings))
	mediaBindingsBySlot := make(map[externalexec.ComfyMediaSlotKey][]externalexec.ComfyInputBinding)
	hasImageSlotBinding := false
	hasMaskSlotBinding := false
	for _, b := range tpl.InputBindings {
		field := strings.TrimSpace(b.LogicalField)
		if b.ValueType.IsMediaRef() {
			slot, _, slotErr := externalexec.ParseComfyMediaSlotKey(field)
			if slotErr != nil {
				return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					slotErr,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI workflow media binding"},
				)
			}
			mediaBindingsBySlot[slot] = append(mediaBindingsBySlot[slot], b)
			if slot.MediaKind == mediacustody.MediaKindImage {
				hasImageSlotBinding = true
				if slot.Role == mediacustody.RoleMask {
					hasMaskSlotBinding = true
				}
			}
			continue
		}
		scalarBindingsByField[field] = append(scalarBindingsByField[field], b)
	}

	declaresInputImage := containsFeature(supportedFeatures, aicapabilities.FeatureInputImage)
	declaresInputMask := containsFeature(supportedFeatures, aicapabilities.FeatureInputMask)
	requestUsesInputImage := opts.RequireInputImage
	requestUsesInputMask := false

	deferredSlots := make(map[externalexec.ComfyMediaSlotKey]struct{}, len(opts.DeferredMediaSlots))
	for _, deferredSlot := range opts.DeferredMediaSlots {
		if _, declared := mediaBindingsBySlot[deferredSlot]; !declared {
			return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", deferredSlot.String())},
			)
		}
		deferredSlots[deferredSlot] = struct{}{}
		if deferredSlot.MediaKind == mediacustody.MediaKindImage {
			if deferredSlot.Role == mediacustody.RoleMask {
				requestUsesInputMask = true
			} else {
				requestUsesInputImage = true
			}
		}
	}

	mediaParams := make(map[externalexec.ComfyMediaSlotKey]any)
	mediaParamRawKey := make(map[externalexec.ComfyMediaSlotKey]string)
	scalarParams := make(map[string]any, len(params))

	paramKeys := make([]string, 0, len(params))
	for rawKey := range params {
		paramKeys = append(paramKeys, rawKey)
	}
	sort.Strings(paramKeys)

	for _, rawKey := range paramKeys {
		rawVal := params[rawKey]
		trimmedKey := strings.TrimSpace(rawKey)
		if trimmedKey == "" {
			return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				grpcerr.ReasonOptions{Message: "empty parameter key is not permitted"},
			)
		}
		if slot, _, slotErr := externalexec.ParseComfyMediaSlotKey(trimmedKey); slotErr == nil {
			if prevRaw, dup := mediaParamRawKey[slot]; dup {
				return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("duplicate alias parameters %q and %q for canonical slot %q", prevRaw, trimmedKey, slot.String())},
				)
			}
			mediaParamRawKey[slot] = trimmedKey
			mediaParams[slot] = rawVal
			if !isOmittedParamValue(rawVal) && slot.MediaKind == mediacustody.MediaKindImage {
				if slot.Role == mediacustody.RoleMask {
					requestUsesInputMask = true
				} else {
					requestUsesInputImage = true
				}
			}
			continue
		}
		if trimmedKey == aicapabilities.FeatureInputImage && !isOmittedParamValue(rawVal) {
			requestUsesInputImage = true
		}
		scalarParams[trimmedKey] = rawVal
	}

	if requestUsesInputImage && (!declaresInputImage || !hasImageSlotBinding) {
		return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			grpcerr.ReasonOptions{Message: "target workflow does not declare input.image media binding"},
		)
	}
	if requestUsesInputMask && ((!declaresInputMask && !declaresInputImage) || !hasMaskSlotBinding) {
		return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			grpcerr.ReasonOptions{Message: "target workflow does not declare input.mask mask.image binding"},
		)
	}

	// Reject any parameter targeting an undeclared/unbound slot or scalar field
	// so callers can never mutate arbitrary nodes or unbound keys in the graph.
	for slot := range mediaParams {
		if _, declared := mediaBindingsBySlot[slot]; !declared {
			return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", slot.String())},
			)
		}
	}
	for key := range scalarParams {
		if _, declared := scalarBindingsByField[key]; !declared {
			if key == aicapabilities.FeatureInputImage || key == aicapabilities.FeatureInputMask {
				return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
					codes.FailedPrecondition,
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					grpcerr.ReasonOptions{Message: "target workflow does not declare input.image reference_image binding"},
				)
			}
			return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("unbound workflow parameter %q cannot be modified", key)},
			)
		}
	}

	// Process scalar bindings deterministically by logical field so multiple
	// bindings sharing one logical field (e.g., two samplers bound to "seed")
	// receive the exact same resolved random seed.
	fieldNames := make([]string, 0, len(scalarBindingsByField))
	for field := range scalarBindingsByField {
		fieldNames = append(fieldNames, field)
	}
	sort.Strings(fieldNames)

	var resolvedSeed *int64

	for _, field := range fieldNames {
		group := scalarBindingsByField[field]
		rawVal, present := scalarParams[field]
		omitted := !present || isOmittedParamValue(rawVal)

		var generatedForField *int64

		for _, binding := range group {
			nodeObj := nodes[binding.NodeID]
			inputsMap, err := ensureNodeInputsMap(nodeObj, binding.NodeID)
			if err != nil {
				return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					err,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI node inputs object"},
				)
			}
			if existing, exists := inputsMap[binding.InputKey]; exists {
				if _, isLink := existing.([]any); isLink {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input binding %s.%s targets a wired link", binding.NodeID, binding.InputKey)},
					)
				}
			}

			switch binding.ValueType {
			case externalexec.ComfyValueString:
				if omitted {
					if binding.Required {
						return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
							codes.InvalidArgument,
							runtimev1.ReasonCode_AI_INPUT_INVALID,
							grpcerr.ReasonOptions{Message: fmt.Sprintf("required string input %q is missing", field)},
						)
					}
					continue
				}
				strVal, ok := extractStringValue(rawVal)
				if !ok {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q must be a string", field)},
					)
				}
				if binding.Required && strings.TrimSpace(strVal) == "" {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("required string input %q must not be empty", field)},
					)
				}
				inputsMap[binding.InputKey] = strVal

			case externalexec.ComfyValueInt64:
				var intVal int64
				if omitted {
					if binding.RandomizeWhenOmitted {
						if generatedForField == nil {
							seedVal, genErr := generateBoundedSeed(binding.MinInt, binding.MaxInt, opts.RandomSeedFunc)
							if genErr != nil {
								return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
									codes.Internal,
									runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
									genErr,
									grpcerr.ReasonOptions{Message: "failed to generate random seed"},
								)
							}
							generatedForField = &seedVal
						}
						intVal = *generatedForField
					} else if binding.Required {
						return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
							codes.InvalidArgument,
							runtimev1.ReasonCode_AI_INPUT_INVALID,
							grpcerr.ReasonOptions{Message: fmt.Sprintf("required int64 input %q is missing", field)},
						)
					} else {
						// Optional, non-randomized: preserve template default untouched.
						continue
					}
				} else {
					parsedInt, parseErr := extractExactInt64Value(rawVal)
					if parseErr != nil {
						return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
							codes.InvalidArgument,
							runtimev1.ReasonCode_AI_INPUT_INVALID,
							parseErr,
							grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q must be an exact 64-bit integer", field)},
						)
					}
					intVal = parsedInt
				}

				if binding.MinInt != nil && intVal < *binding.MinInt {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q value %d is below minimum %d", field, intVal, *binding.MinInt)},
					)
				}
				if binding.MaxInt != nil && intVal > *binding.MaxInt {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q value %d exceeds maximum %d", field, intVal, *binding.MaxInt)},
					)
				}

				// Store as json.Number so json.Marshal writes the exact 64-bit decimal
				// literal without ever passing through float64.
				inputsMap[binding.InputKey] = json.Number(strconv.FormatInt(intVal, 10))
				if field == "seed" || binding.RandomizeWhenOmitted {
					v := intVal
					resolvedSeed = &v
				}

			case externalexec.ComfyValueFloat64:
				if omitted {
					if binding.Required {
						return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
							codes.InvalidArgument,
							runtimev1.ReasonCode_AI_INPUT_INVALID,
							grpcerr.ReasonOptions{Message: fmt.Sprintf("required float64 input %q is missing", field)},
						)
					}
					continue
				}
				floatVal, parseErr := extractFiniteFloat64Value(rawVal)
				if parseErr != nil {
					return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						parseErr,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q must be a finite number", field)},
					)
				}
				if binding.MinFloat != nil && floatVal < *binding.MinFloat {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q value is below minimum", field)},
					)
				}
				if binding.MaxFloat != nil && floatVal > *binding.MaxFloat {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q value exceeds maximum", field)},
					)
				}
				inputsMap[binding.InputKey] = floatVal

			case externalexec.ComfyValueBool:
				if omitted {
					if binding.Required {
						return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
							codes.InvalidArgument,
							runtimev1.ReasonCode_AI_INPUT_INVALID,
							grpcerr.ReasonOptions{Message: fmt.Sprintf("required bool input %q is missing", field)},
						)
					}
					continue
				}
				boolVal, ok := extractBoolValue(rawVal)
				if !ok {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q must be a boolean", field)},
					)
				}
				inputsMap[binding.InputKey] = boolVal

			default:
				return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("unsupported binding value type %q", binding.ValueType)},
				)
			}
		}
	}

	// Process canonical media slots deterministically (multiple bindings sharing
	// the same canonical (role, media_kind, ordinal) receive fan-out of 1 logical input).
	slotKeys := make([]externalexec.ComfyMediaSlotKey, 0, len(mediaBindingsBySlot))
	for slot := range mediaBindingsBySlot {
		slotKeys = append(slotKeys, slot)
	}
	sort.Slice(slotKeys, func(i, j int) bool {
		return slotKeys[i].String() < slotKeys[j].String()
	})
	for _, slot := range slotKeys {
		group := mediaBindingsBySlot[slot]
		rawVal, present := mediaParams[slot]
		omitted := !present || isOmittedParamValue(rawVal)
		_, isDeferred := deferredSlots[slot]
		if !isDeferred && opts.RequireInputImage && slot.MediaKind == mediacustody.MediaKindImage {
			isDeferred = true
		}

		for _, binding := range group {
			nodeObj := nodes[binding.NodeID]
			inputsMap, err := ensureNodeInputsMap(nodeObj, binding.NodeID)
			if err != nil {
				return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					err,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI node inputs object"},
				)
			}
			if existing, exists := inputsMap[binding.InputKey]; exists {
				if _, isLink := existing.([]any); isLink {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input binding %s.%s targets a wired link", binding.NodeID, binding.InputKey)},
					)
				}
			}
			if omitted {
				if binding.Required && !isDeferred {
					return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("required media input %q is missing", slot.String())},
					)
				}
				continue
			}
			refVal, ok := extractStringValue(rawVal)
			if !ok || strings.TrimSpace(refVal) == "" {
				return FrozenGraphResult{}, grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("input %q must be a non-empty media reference string", slot.String())},
				)
			}
			inputsMap[binding.InputKey] = strings.TrimSpace(refVal)
		}
	}

	encoded, err := json.Marshal(nodes)
	if err != nil {
		return FrozenGraphResult{}, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			err,
			grpcerr.ReasonOptions{Message: "failed to encode frozen ComfyUI workflow graph"},
		)
	}

	return FrozenGraphResult{
		FrozenAPIPromptJSON: string(encoded),
		ResolvedSeed:        resolvedSeed,
		RequiredNodeClasses: requiredClasses,
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// InjectUploadedImageRefs injects remote uploaded media references (such as
// ComfyUI "<subfolder>/<name>" or Comfy API v2 asset references) into a deep
// copy of frozenAPIPromptJSON strictly at declared canonical media bindings
// (supporting fan-out to multiple nodes sharing the same canonical slot),
// preserving all 64-bit integer literals already frozen in the graph.
func InjectUploadedImageRefs(
	frozenAPIPromptJSON string,
	inputBindings []externalexec.ComfyInputBinding,
	uploadedRefs map[string]string,
	dialect externalexec.AdapterKind,
) (string, error) {
	if len(uploadedRefs) == 0 {
		// Still validate JSON integrity without re-encoding numbers through float64.
		if _, _, err := parseComfyPromptGraph(frozenAPIPromptJSON); err != nil {
			return "", grpcerr.WrapWithReasonCode(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
				err,
				grpcerr.ReasonOptions{Message: "invalid frozen ComfyUI workflow graph"},
			)
		}
		return frozenAPIPromptJSON, nil
	}

	nodes, _, err := parseComfyPromptGraph(frozenAPIPromptJSON)
	if err != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "invalid frozen ComfyUI workflow graph"},
		)
	}
	if _, slotErr := externalexec.SummarizeComfyMediaSlots(inputBindings); slotErr != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			slotErr,
			grpcerr.ReasonOptions{Message: "invalid ComfyUI workflow media bindings"},
		)
	}

	mediaBindingsBySlot := make(map[externalexec.ComfyMediaSlotKey][]externalexec.ComfyInputBinding)
	for _, b := range inputBindings {
		if b.ValueType.IsMediaRef() {
			slot, _, parseErr := externalexec.ParseComfyMediaSlotKey(strings.TrimSpace(b.LogicalField))
			if parseErr != nil {
				return "", grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					parseErr,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI workflow media binding"},
				)
			}
			mediaBindingsBySlot[slot] = append(mediaBindingsBySlot[slot], b)
		}
	}

	fields := make([]string, 0, len(uploadedRefs))
	for field := range uploadedRefs {
		fields = append(fields, field)
	}
	sort.Strings(fields)

	seenUploadedSlots := make(map[externalexec.ComfyMediaSlotKey]string, len(uploadedRefs))
	for _, rawField := range fields {
		field := strings.TrimSpace(rawField)
		refVal := strings.TrimSpace(uploadedRefs[rawField])
		if refVal == "" {
			return "", grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("empty uploaded media reference for %q", field)},
			)
		}
		slot, _, parseErr := externalexec.ParseComfyMediaSlotKey(field)
		if parseErr != nil {
			return "", grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", field)},
			)
		}
		if prevField, dup := seenUploadedSlots[slot]; dup {
			return "", grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("duplicate alias uploaded references %q and %q for canonical slot %q", prevField, field, slot.String())},
			)
		}
		seenUploadedSlots[slot] = field

		if dialect.IsComfy() && !dialect.SupportsUploadMediaKind(slot.MediaKind) {
			return "", aidiagnostic.New(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: "comfyui.workflow",
					Field:   slot.String(),
				},
				fmt.Sprintf("adapter %q does not support uploading %s media for slot %q", dialect, slot.MediaKind, slot.String()),
			)
		}
		group := mediaBindingsBySlot[slot]
		if len(group) == 0 {
			return "", grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", slot.String())},
			)
		}
		for _, binding := range group {
			nodeObj, exists := nodes[binding.NodeID]
			if !exists {
				return "", grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("media binding references missing node %q", binding.NodeID)},
				)
			}
			inputsMap, err := ensureNodeInputsMap(nodeObj, binding.NodeID)
			if err != nil {
				return "", grpcerr.WrapWithReasonCode(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
					err,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI node inputs object"},
				)
			}
			if existing, hasKey := inputsMap[binding.InputKey]; hasKey {
				if _, isLink := existing.([]any); isLink {
					return "", grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("media binding %s.%s targets a wired link", binding.NodeID, binding.InputKey)},
					)
				}
			}
			if dialect == externalexec.AdapterComfyAPIV2 {
				inputsMap[binding.InputKey] = map[string]any{"__type": "core/ASSET", "info": map[string]string{"id": refVal}}
			} else {
				inputsMap[binding.InputKey] = refVal
			}
		}
	}

	encoded, err := json.Marshal(nodes)
	if err != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			err,
			grpcerr.ReasonOptions{Message: "failed to encode frozen ComfyUI graph with uploaded media references"},
		)
	}
	return string(encoded), nil
}

// ExtractRequiredNodeClasses parses apiPromptJSON (using json.Number) and returns
// the sorted distinct set of node class_type names present in the graph.
func ExtractRequiredNodeClasses(apiPromptJSON string) ([]string, error) {
	_, classes, err := parseComfyPromptGraph(apiPromptJSON)
	if err != nil {
		return nil, err
	}
	return classes, nil
}

// ValidateMediaJobCaptureForAdapter validates a frozen MediaJobCapture before
// any remote upload or dispatch occurs, enforcing honest adapter upload
// media-kind support for every InputArtifactRef when adapterKind is non-empty.
func ValidateMediaJobCaptureForAdapter(cap *externalexec.MediaJobCapture, adapterKind externalexec.AdapterKind) error {
	return validateMediaJobCapture(cap, adapterKind)
}

func resolveInputArtifactSlot(art externalexec.InputArtifactRef) (externalexec.ComfyMediaSlotKey, error) {
	field := strings.TrimSpace(art.LogicalField)
	if field != "" {
		slot, _, err := externalexec.ParseComfyMediaSlotKey(field)
		if err != nil {
			return externalexec.ComfyMediaSlotKey{}, err
		}
		return slot, nil
	}
	if art.Role != "" && art.MediaKind != "" {
		return externalexec.ComfySlotKeyForCapturedInput(mediacustody.CapturedInput{
			Role:      art.Role,
			MediaKind: art.MediaKind,
			Ordinal:   art.Ordinal,
		})
	}
	return externalexec.ComfyMediaSlotKey{}, errors.New("logical_field or (role, media_kind, ordinal) is required")
}

func validateMediaJobCapture(cap *externalexec.MediaJobCapture, adapterKind externalexec.AdapterKind) error {
	if cap == nil {
		return grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			grpcerr.ReasonOptions{Message: "media job capture is required"},
		)
	}
	if strings.TrimSpace(cap.JobID) == "" {
		return grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			grpcerr.ReasonOptions{Message: "media job capture job_id is required"},
		)
	}
	nodes, _, err := parseComfyPromptGraph(cap.FrozenAPIPromptJSON)
	if err != nil {
		return grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "media job capture frozen_api_prompt_json is invalid"},
		)
	}
	if err := validateBindingsAgainstGraph(nodes, cap.InputBindings, cap.OutputBindings); err != nil {
		return grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "media job capture bindings are invalid"},
		)
	}

	declaredMediaSlots := make(map[externalexec.ComfyMediaSlotKey]struct{})
	for _, b := range cap.InputBindings {
		if b.ValueType.IsMediaRef() {
			if slot, _, parseErr := externalexec.ParseComfyMediaSlotKey(strings.TrimSpace(b.LogicalField)); parseErr == nil {
				declaredMediaSlots[slot] = struct{}{}
			}
		}
	}

	if len(cap.InputArtifacts) > 0 {
		if len(declaredMediaSlots) == 0 {
			return grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				grpcerr.ReasonOptions{Message: "target workflow does not declare input.image media binding"},
			)
		}
		if cap.OpenInputArtifact == nil {
			return grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				grpcerr.ReasonOptions{Message: "input artifact reader is required for media upload"},
			)
		}
		seenSlots := make(map[externalexec.ComfyMediaSlotKey]struct{}, len(cap.InputArtifacts))
		for i, art := range cap.InputArtifacts {
			slot, slotErr := resolveInputArtifactSlot(art)
			if slotErr != nil {
				if strings.TrimSpace(art.LogicalField) == "" && art.Role == "" {
					return grpcerr.WithReasonCodeOptions(
						codes.InvalidArgument,
						runtimev1.ReasonCode_AI_INPUT_INVALID,
						grpcerr.ReasonOptions{Message: fmt.Sprintf("input_artifacts[%d] logical_field is required", i)},
					)
				}
				return grpcerr.WithReasonCodeOptions(
					codes.FailedPrecondition,
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", strings.TrimSpace(art.LogicalField))},
				)
			}
			if _, ok := declaredMediaSlots[slot]; !ok {
				return grpcerr.WithReasonCodeOptions(
					codes.FailedPrecondition,
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("target workflow does not declare media binding for %q", slot.String())},
				)
			}
			if _, dup := seenSlots[slot]; dup {
				return grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("duplicate input artifact targeting canonical slot %q", slot.String())},
				)
			}
			seenSlots[slot] = struct{}{}

			if adapterKind.IsComfy() && !adapterKind.SupportsUploadMediaKind(slot.MediaKind) {
				return aidiagnostic.New(
					codes.FailedPrecondition,
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					aidiagnostic.ExecutionDiagnostic{
						Layer:   aidiagnostic.DialectSurface,
						Dialect: "comfyui.workflow",
						Field:   slot.String(),
					},
					fmt.Sprintf("adapter %q does not support uploading %s media for slot %q", adapterKind, slot.MediaKind, slot.String()),
				)
			}
			if strings.TrimSpace(art.CustodyBodyID) == "" && strings.TrimSpace(art.ArtifactID) == "" {
				return grpcerr.WithReasonCodeOptions(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					grpcerr.ReasonOptions{Message: fmt.Sprintf("input_artifacts[%d] artifact_id or custody_body_id is required", i)},
				)
			}
		}
	}

	return nil
}

// RequiredOutputBindings returns all output bindings marked Required, or all
// declared output bindings if none explicitly set Required=true.
func RequiredOutputBindings(bindings []externalexec.ComfyOutputBinding) []externalexec.ComfyOutputBinding {
	required := make([]externalexec.ComfyOutputBinding, 0, len(bindings))
	for _, b := range bindings {
		if b.Required {
			required = append(required, b)
		}
	}
	if len(required) > 0 {
		return required
	}
	return append([]externalexec.ComfyOutputBinding(nil), bindings...)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// RequiredOutputAncestors computes the complete set of node IDs consisting of
// all required bound output nodes and all of their transitive upstream ancestor
// nodes in apiPromptJSON. Cycles are handled safely.
func RequiredOutputAncestors(
	apiPromptJSON string,
	outputBindings []externalexec.ComfyOutputBinding,
) (map[string]struct{}, error) {
	nodes, _, err := parseComfyPromptGraph(apiPromptJSON)
	if err != nil {
		return nil, err
	}
	requiredOutputs := RequiredOutputBindings(outputBindings)
	visited := make(map[string]struct{}, len(nodes))
	queue := make([]string, 0, len(requiredOutputs))

	for _, b := range requiredOutputs {
		nodeID := strings.TrimSpace(b.NodeID)
		if nodeID == "" {
			continue
		}
		if _, exists := nodes[nodeID]; !exists {
			continue
		}
		if _, seen := visited[nodeID]; !seen {
			visited[nodeID] = struct{}{}
			queue = append(queue, nodeID)
		}
	}

	for len(queue) > 0 {
		currID := queue[0]
		queue = queue[1:]

		nodeObj := nodes[currID]
		inputsMap, ok := nodeObj["inputs"].(map[string]any)
		if !ok || inputsMap == nil {
			continue
		}
		for _, rawInput := range inputsMap {
			srcID, isLink := parseComfyLinkSource(rawInput)
			if !isLink {
				continue
			}
			if _, exists := nodes[srcID]; !exists {
				continue
			}
			if _, seen := visited[srcID]; !seen {
				visited[srcID] = struct{}{}
				queue = append(queue, srcID)
			}
		}
	}

	return visited, nil
}

// ImpactedRequiredNodeErrors returns the sorted node IDs present in nodeErrors
// that belong to any required bound output node or its upstream ancestor set.
// Unbound/non-required side-branch node errors are excluded.
func ImpactedRequiredNodeErrors(
	apiPromptJSON string,
	outputBindings []externalexec.ComfyOutputBinding,
	nodeErrors map[string]any,
) ([]string, error) {
	if len(nodeErrors) == 0 {
		return nil, nil
	}
	requiredSet, err := RequiredOutputAncestors(apiPromptJSON, outputBindings)
	if err != nil {
		return nil, err
	}
	impacted := make([]string, 0)
	for nodeID := range nodeErrors {
		trimmed := strings.TrimSpace(nodeID)
		if _, inRequired := requiredSet[trimmed]; inRequired {
			impacted = append(impacted, trimmed)
		}
	}
	sort.Strings(impacted)
	return impacted, nil
}

// SniffImageMagic detects PNG, JPEG, WebP, or GIF magic bytes from header.
// Returns the canonical MIME type or an error for empty/unsupported payloads.
func SniffImageMagic(header []byte) (string, error) {
	if len(header) == 0 {
		return "", fmt.Errorf("%w: empty payload", ErrInvalidImageArtifact)
	}
	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if len(header) >= 8 && bytes.Equal(header[:8], []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) {
		return "image/png", nil
	}
	// JPEG: FF D8 FF
	if len(header) >= 3 && header[0] == 0xFF && header[1] == 0xD8 && header[2] == 0xFF {
		return "image/jpeg", nil
	}
	// WebP: RIFF....WEBP
	if len(header) >= 12 && bytes.Equal(header[:4], []byte("RIFF")) && bytes.Equal(header[8:12], []byte("WEBP")) {
		return "image/webp", nil
	}
	// GIF: GIF87a or GIF89a
	if len(header) >= 6 && (bytes.Equal(header[:6], []byte("GIF87a")) || bytes.Equal(header[:6], []byte("GIF89a"))) {
		return "image/gif", nil
	}
	return "", fmt.Errorf("%w: unrecognized image header magic bytes", ErrInvalidImageArtifact)
}

func effectiveMaxArtifactBytes(configured int64, capabilityContract string) int64 {
	if configured > 0 {
		return configured
	}
	if strings.TrimSpace(capabilityContract) == aicapabilities.VideoGenerate {
		return DefaultMaxVideoArtifactBytes
	}
	return DefaultMaxArtifactBytes
}

// VerifyRequiredOutputsCollected verifies that collected artifacts satisfy every
// required output binding slot with at least one non-empty artifact.
func VerifyRequiredOutputsCollected(
	outputBindings []externalexec.ComfyOutputBinding,
	collected []externalexec.CollectedArtifact,
) error {
	if len(collected) == 0 {
		return grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "external ComfyUI job produced no media artifacts"},
		)
	}
	required := RequiredOutputBindings(outputBindings)
	countsBySlot := make(map[string]int, len(collected))
	for _, art := range collected {
		if art.SizeBytes <= 0 {
			return grpcerr.WithReasonCodeOptions(
				codes.Internal,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				grpcerr.ReasonOptions{Message: "collected ComfyUI artifact has zero size"},
			)
		}
		countsBySlot[strings.TrimSpace(art.OutputSlot)]++
	}
	for _, b := range required {
		slot := strings.TrimSpace(b.OutputSlot)
		if countsBySlot[slot] == 0 {
			return grpcerr.WithReasonCodeOptions(
				codes.Internal,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("required output slot %q produced no artifacts", slot)},
			)
		}
	}
	return nil
}

// VerifyRequiredOutputLocators verifies that observation outputs cover every
// required output binding before downloading artifacts.
func VerifyRequiredOutputLocators(
	outputBindings []externalexec.ComfyOutputBinding,
	locators []externalexec.ExternalOutputLocator,
) error {
	if len(locators) == 0 {
		return grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "external ComfyUI job completed without required outputs"},
		)
	}
	required := RequiredOutputBindings(outputBindings)
	countsBySlot := make(map[string]int, len(locators))
	for _, loc := range locators {
		countsBySlot[strings.TrimSpace(loc.OutputSlot)]++
	}
	for _, b := range required {
		slot := strings.TrimSpace(b.OutputSlot)
		if countsBySlot[slot] == 0 {
			return grpcerr.WithReasonCodeOptions(
				codes.Internal,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				grpcerr.ReasonOptions{Message: fmt.Sprintf("required output slot %q missing from remote job outputs", slot)},
			)
		}
	}
	return nil
}

type budgetedReader struct {
	src       io.Reader
	maxBytes  int64
	readBytes int64
	exceeded  bool
}

func (r *budgetedReader) Read(p []byte) (int, error) {
	if r.exceeded {
		return 0, ErrArtifactTooLarge
	}
	remaining := r.maxBytes - r.readBytes
	if remaining < 0 {
		r.exceeded = true
		return 0, ErrArtifactTooLarge
	}
	// Read up to remaining+1 bytes so we accurately detect any overflow beyond maxBytes.
	limit := int64(len(p))
	if limit > remaining+1 {
		limit = remaining + 1
	}
	n, err := r.src.Read(p[:limit])
	if n > 0 {
		if r.readBytes+int64(n) > r.maxBytes {
			r.exceeded = true
			return 0, ErrArtifactTooLarge
		}
		r.readBytes += int64(n)
	}
	return n, err
}

// --- Shared internal helpers ---

func parseComfyPromptGraph(rawJSON string) (map[string]map[string]any, []string, error) {
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" {
		return nil, nil, errors.New("api_prompt_json is empty")
	}
	if len(trimmed) > maxWorkflowJSONBytes {
		return nil, nil, fmt.Errorf("api_prompt_json exceeds %d bytes", maxWorkflowJSONBytes)
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()

	var root map[string]any
	if err := dec.Decode(&root); err != nil {
		return nil, nil, fmt.Errorf("parse api_prompt_json: %w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, nil, errors.New("api_prompt_json contains trailing data")
	}
	if len(root) == 0 {
		return nil, nil, errors.New("api_prompt_json must contain at least one node")
	}

	nodes := make(map[string]map[string]any, len(root))
	classSet := make(map[string]struct{}, len(root))
	for nodeID, rawNode := range root {
		if strings.TrimSpace(nodeID) == "" || strings.TrimSpace(nodeID) != nodeID {
			return nil, nil, fmt.Errorf("invalid node id %q", nodeID)
		}
		nodeObj, ok := rawNode.(map[string]any)
		if !ok || nodeObj == nil {
			return nil, nil, fmt.Errorf("node %q must be a JSON object", nodeID)
		}
		classTypeRaw, exists := nodeObj["class_type"]
		classType, ok := classTypeRaw.(string)
		if !exists || !ok || strings.TrimSpace(classType) == "" {
			return nil, nil, fmt.Errorf("node %q missing non-empty string class_type", nodeID)
		}
		classSet[strings.TrimSpace(classType)] = struct{}{}
		if inputsRaw, hasInputs := nodeObj["inputs"]; hasInputs && inputsRaw != nil {
			if _, ok := inputsRaw.(map[string]any); !ok {
				return nil, nil, fmt.Errorf("node %q inputs must be a JSON object", nodeID)
			}
		}
		nodes[nodeID] = nodeObj
	}

	classes := make([]string, 0, len(classSet))
	for c := range classSet {
		classes = append(classes, c)
	}
	sort.Strings(classes)
	return nodes, classes, nil
}

func validateBindingsAgainstGraph(
	nodes map[string]map[string]any,
	inputBindings []externalexec.ComfyInputBinding,
	outputBindings []externalexec.ComfyOutputBinding,
) error {
	seenIn := make(map[string]struct{}, len(inputBindings))
	for i, b := range inputBindings {
		field := strings.TrimSpace(b.LogicalField)
		nodeID := strings.TrimSpace(b.NodeID)
		inputKey := strings.TrimSpace(b.InputKey)
		if field == "" || nodeID == "" || inputKey == "" {
			return fmt.Errorf("input_bindings[%d] requires logical_field, node_id, and input_key", i)
		}
		if !b.ValueType.Valid() {
			return fmt.Errorf("input_bindings[%d] has unsupported value_type %q", i, b.ValueType)
		}
		nodeObj, exists := nodes[nodeID]
		if !exists {
			return fmt.Errorf("input_bindings[%d] references missing node %q", i, nodeID)
		}
		if inputsMap, ok := nodeObj["inputs"].(map[string]any); ok {
			if existing, hasKey := inputsMap[inputKey]; hasKey {
				if _, isLink := existing.([]any); isLink {
					return fmt.Errorf("input_bindings[%d] targets wired link %s.%s", i, nodeID, inputKey)
				}
			}
		}
		slotKey := nodeID + "\x00" + inputKey
		if _, dup := seenIn[slotKey]; dup {
			return fmt.Errorf("duplicate input binding for %s.%s", nodeID, inputKey)
		}
		seenIn[slotKey] = struct{}{}
		if b.MinInt != nil && b.MaxInt != nil && *b.MinInt > *b.MaxInt {
			return fmt.Errorf("input_bindings[%d] min_int exceeds max_int", i)
		}
		if b.MinFloat != nil && b.MaxFloat != nil && *b.MinFloat > *b.MaxFloat {
			return fmt.Errorf("input_bindings[%d] min_float exceeds max_float", i)
		}
	}
	if _, err := externalexec.SummarizeComfyMediaSlots(inputBindings); err != nil {
		return err
	}

	if len(outputBindings) == 0 {
		return errors.New("at least one output_binding is required")
	}
	seenSlots := make(map[string]struct{}, len(outputBindings))
	for i, b := range outputBindings {
		slot := strings.TrimSpace(b.OutputSlot)
		nodeID := strings.TrimSpace(b.NodeID)
		outKey := strings.TrimSpace(b.OutputKey)
		if slot == "" || nodeID == "" || outKey == "" {
			return fmt.Errorf("output_bindings[%d] requires output_slot, node_id, and output_key", i)
		}
		if _, exists := nodes[nodeID]; !exists {
			return fmt.Errorf("output_bindings[%d] references missing node %q", i, nodeID)
		}
		if _, dup := seenSlots[slot]; dup {
			return fmt.Errorf("duplicate output_slot %q", slot)
		}
		seenSlots[slot] = struct{}{}
	}
	return nil
}

func ensureNodeInputsMap(nodeObj map[string]any, nodeID string) (map[string]any, error) {
	raw, exists := nodeObj["inputs"]
	if !exists || raw == nil {
		m := make(map[string]any)
		nodeObj["inputs"] = m
		return m, nil
	}
	m, ok := raw.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("node %q inputs is not a JSON object", nodeID)
	}
	return m, nil
}

func parseComfyLinkSource(raw any) (string, bool) {
	arr, ok := raw.([]any)
	if !ok || len(arr) != 2 {
		return "", false
	}
	srcNode, ok := arr[0].(string)
	if !ok || strings.TrimSpace(srcNode) == "" {
		return "", false
	}
	if !isJSONInteger(arr[1]) {
		return "", false
	}
	return srcNode, true
}

func isJSONInteger(v any) bool {
	switch n := v.(type) {
	case json.Number:
		_, err := strconv.ParseInt(string(n), 10, 64)
		return err == nil
	case int, int32, int64, uint, uint32, uint64:
		return true
	case float64:
		return !math.IsNaN(n) && !math.IsInf(n, 0) && math.Trunc(n) == n
	default:
		return false
	}
}

func containsFeature(features []string, target string) bool {
	for _, f := range features {
		if strings.TrimSpace(f) == target {
			return true
		}
	}
	return false
}

func isOmittedParamValue(v any) bool {
	if v == nil {
		return true
	}
	switch typed := v.(type) {
	case *int64:
		return typed == nil
	case *int:
		return typed == nil
	case *int32:
		return typed == nil
	case *uint64:
		return typed == nil
	case *float64:
		return typed == nil
	case *float32:
		return typed == nil
	case *string:
		return typed == nil
	case *bool:
		return typed == nil
	case *json.Number:
		return typed == nil
	default:
		return false
	}
}

func extractStringValue(v any) (string, bool) {
	switch typed := v.(type) {
	case string:
		return typed, true
	case *string:
		if typed == nil {
			return "", false
		}
		return *typed, true
	default:
		return "", false
	}
}

func extractBoolValue(v any) (bool, bool) {
	switch typed := v.(type) {
	case bool:
		return typed, true
	case *bool:
		if typed == nil {
			return false, false
		}
		return *typed, true
	default:
		return false, false
	}
}

// extractExactInt64Value parses integer inputs strictly without ever converting
// through float64, preserving full 64-bit integer precision (including 0,
// 9007199254740993, and math.MaxInt64).
func extractExactInt64Value(v any) (int64, error) {
	switch typed := v.(type) {
	case int64:
		return typed, nil
	case *int64:
		if typed == nil {
			return 0, errors.New("nil *int64")
		}
		return *typed, nil
	case int:
		return int64(typed), nil
	case *int:
		if typed == nil {
			return 0, errors.New("nil *int")
		}
		return int64(*typed), nil
	case int32:
		return int64(typed), nil
	case *int32:
		if typed == nil {
			return 0, errors.New("nil *int32")
		}
		return int64(*typed), nil
	case int16:
		return int64(typed), nil
	case int8:
		return int64(typed), nil
	case uint64:
		if typed > math.MaxInt64 {
			return 0, fmt.Errorf("uint64 value %d exceeds int64 range", typed)
		}
		return int64(typed), nil
	case *uint64:
		if typed == nil {
			return 0, errors.New("nil *uint64")
		}
		if *typed > math.MaxInt64 {
			return 0, fmt.Errorf("uint64 value %d exceeds int64 range", *typed)
		}
		return int64(*typed), nil
	case uint:
		if uint64(typed) > math.MaxInt64 {
			return 0, fmt.Errorf("uint value %d exceeds int64 range", typed)
		}
		return int64(typed), nil
	case uint32:
		return int64(typed), nil
	case uint16:
		return int64(typed), nil
	case uint8:
		return int64(typed), nil
	case json.Number:
		s := strings.TrimSpace(string(typed))
		if s == "" {
			return 0, errors.New("empty json.Number")
		}
		return strconv.ParseInt(s, 10, 64)
	case *json.Number:
		if typed == nil {
			return 0, errors.New("nil *json.Number")
		}
		s := strings.TrimSpace(string(*typed))
		if s == "" {
			return 0, errors.New("empty json.Number")
		}
		return strconv.ParseInt(s, 10, 64)
	case float64, float32, *float64, *float32:
		return 0, errors.New("float values are forbidden for int64 bindings to preserve 64-bit precision")
	default:
		return 0, fmt.Errorf("unsupported int64 value type %T", v)
	}
}

func extractFiniteFloat64Value(v any) (float64, error) {
	var out float64
	switch typed := v.(type) {
	case float64:
		out = typed
	case *float64:
		if typed == nil {
			return 0, errors.New("nil *float64")
		}
		out = *typed
	case float32:
		out = float64(typed)
	case *float32:
		if typed == nil {
			return 0, errors.New("nil *float32")
		}
		out = float64(*typed)
	case int64:
		out = float64(typed)
	case int:
		out = float64(typed)
	case int32:
		out = float64(typed)
	case json.Number:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(string(typed)), 64)
		if err != nil {
			return 0, err
		}
		out = parsed
	case *json.Number:
		if typed == nil {
			return 0, errors.New("nil *json.Number")
		}
		parsed, err := strconv.ParseFloat(strings.TrimSpace(string(*typed)), 64)
		if err != nil {
			return 0, err
		}
		out = parsed
	default:
		return 0, fmt.Errorf("unsupported float64 value type %T", v)
	}
	if math.IsNaN(out) || math.IsInf(out, 0) {
		return 0, errors.New("non-finite float64 value is forbidden")
	}
	return out, nil
}

func generateBoundedSeed(minInt, maxInt *int64, customFn func() (int64, error)) (int64, error) {
	lo := int64(0)
	hi := int64(math.MaxInt64)
	if minInt != nil {
		lo = *minInt
	}
	if maxInt != nil {
		hi = *maxInt
	}
	if lo > hi {
		return 0, fmt.Errorf("invalid seed bounds [%d, %d]", lo, hi)
	}
	if customFn != nil {
		v, err := customFn()
		if err != nil {
			return 0, err
		}
		if v < lo || v > hi {
			return 0, fmt.Errorf("generated seed %d out of bounds [%d, %d]", v, lo, hi)
		}
		return v, nil
	}
	// Compute span = (hi - lo) + 1 using big.Int to avoid int64 overflow.
	bigLo := big.NewInt(lo)
	bigHi := big.NewInt(hi)
	span := new(big.Int).Sub(bigHi, bigLo)
	span.Add(span, big.NewInt(1))

	offset, err := rand.Int(rand.Reader, span)
	if err != nil {
		return 0, fmt.Errorf("crypto/rand seed: %w", err)
	}
	result := new(big.Int).Add(bigLo, offset)
	if !result.IsInt64() {
		return 0, errors.New("generated seed overflowed int64")
	}
	return result.Int64(), nil
}

// --- Shared HTTP / Auth / URL / Error helpers reused by ServerAdapter and V2Adapter ---

func applyEndpointAuth(req *http.Request, ep externalexec.ResolvedEndpoint) error {
	switch ep.AuthKind {
	case "", externalexec.AuthNone:
		return nil
	case externalexec.AuthBearerToken:
		token := strings.TrimSpace(ep.BearerToken)
		if token == "" {
			return grpcerr.WithReasonCodeOptions(
				codes.Unauthenticated,
				runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
				grpcerr.ReasonOptions{Message: "external executor bearer token credential is missing"},
			)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		return nil
	default:
		return grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			grpcerr.ReasonOptions{Message: "unsupported external executor auth kind"},
		)
	}
}

func authHeadersForEndpoint(ep externalexec.ResolvedEndpoint) (http.Header, error) {
	headers := make(http.Header)
	switch ep.AuthKind {
	case "", externalexec.AuthNone:
		return headers, nil
	case externalexec.AuthBearerToken:
		token := strings.TrimSpace(ep.BearerToken)
		if token == "" {
			return nil, grpcerr.WithReasonCodeOptions(
				codes.Unauthenticated,
				runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
				grpcerr.ReasonOptions{Message: "external executor bearer token credential is missing"},
			)
		}
		headers.Set("Authorization", "Bearer "+token)
		return headers, nil
	default:
		return nil, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			grpcerr.ReasonOptions{Message: "unsupported external executor auth kind"},
		)
	}
}

func joinOriginPath(baseURL string, path string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || parsed.Host == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			grpcerr.ReasonOptions{Message: "invalid external executor base endpoint"},
		)
	}
	basePath := strings.TrimRight(parsed.Path, "/")
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	parsed.Path = basePath + path
	parsed.RawPath = ""
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String(), nil
}

func sameURLOrigin(aRaw, bRaw string) bool {
	a, errA := url.Parse(strings.TrimSpace(aRaw))
	b, errB := url.Parse(strings.TrimSpace(bRaw))
	if errA != nil || errB != nil || a.Host == "" || b.Host == "" {
		return false
	}
	return strings.EqualFold(a.Scheme, b.Scheme) &&
		strings.EqualFold(a.Hostname(), b.Hostname()) &&
		effectiveURLPort(a) == effectiveURLPort(b)
}

func effectiveURLPort(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	switch strings.ToLower(u.Scheme) {
	case "https", "wss":
		return "443"
	default:
		return "80"
	}
}

func extensionForImageMime(mimeType string) string {
	return extensionForMediaMime(mimeType, mediacustody.MediaKindImage)
}

func extensionForMediaMime(mimeType string, kind mediacustody.MediaKind) string {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/png":
		return ".png"
	case "video/mp4":
		return ".mp4"
	case "video/webm":
		return ".webm"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	case "audio/mpeg", "audio/mp3":
		return ".mp3"
	case "audio/flac":
		return ".flac"
	case "audio/ogg":
		return ".ogg"
	default:
		switch kind {
		case mediacustody.MediaKindVideo:
			return ".mp4"
		case mediacustody.MediaKindAudio:
			return ".wav"
		default:
			return ".png"
		}
	}
}

func defaultMimeForMediaKind(kind mediacustody.MediaKind) string {
	switch kind {
	case mediacustody.MediaKindVideo:
		return "video/mp4"
	case mediacustody.MediaKindAudio:
		return "audio/wav"
	default:
		return "image/png"
	}
}

func sanitizePathToken(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "artifact"
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	for _, r := range trimmed {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), "_")
	if out == "" {
		return "artifact"
	}
	if len(out) > 96 {
		out = out[:96]
	}
	return out
}

func reasonCodePtr(rc runtimev1.ReasonCode) *runtimev1.ReasonCode {
	v := rc
	return &v
}

func mapHTTPStatusReason(statusCode int) (codes.Code, runtimev1.ReasonCode, string) {
	switch statusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return codes.Unauthenticated, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, "external ComfyUI authentication failed"
	case http.StatusTooManyRequests:
		return codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, "external ComfyUI rate limited request"
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, "external ComfyUI request timed out"
	case http.StatusBadGateway, http.StatusServiceUnavailable:
		return codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, "external ComfyUI service unavailable"
	case http.StatusNotFound:
		return codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND, "external ComfyUI resource not found"
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, "external ComfyUI rejected request payload"
	default:
		if statusCode >= 500 {
			return codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Sprintf("external ComfyUI server error (HTTP %d)", statusCode)
		}
		return codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Sprintf("external ComfyUI unexpected status (HTTP %d)", statusCode)
	}
}

// sanitizeTransportError maps transport/policy/context errors into typed gRPC
// ReasonCode errors without ever leaking URLs, private IPs, or Bearer tokens.
func sanitizeTransportError(err error, operation string) (codes.Code, runtimev1.ReasonCode, string, error) {
	if err == nil {
		return codes.OK, runtimev1.ReasonCode_ACTION_EXECUTED, "", nil
	}
	// Strip *url.Error wrappers produced by http.Client.Do so raw request URLs
	// and destination IPs never leak through err.Error() on policy/redirect/DNS errors.
	for {
		var urlErr *url.Error
		if !errors.As(err, &urlErr) || urlErr.Err == nil {
			break
		}
		err = urlErr.Err
	}
	if denied := externalexec.OutboundDenial(err); denied != nil {
		if reason, ok := grpcerr.ExtractReasonCode(denied); ok {
			return codes.PermissionDenied, reason, "external execution access withdrawn", err
		}
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		switch reason {
		case runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND:
			return codes.PermissionDenied, reason, "external execution access withdrawn", grpcerr.WithReasonCode(codes.PermissionDenied, reason)
		}
	}
	if errors.Is(err, externalexec.ErrEndpointPolicyRejected) || errors.Is(err, externalexec.ErrRedirectPolicyRejected) {
		return codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, "external executor endpoint or redirect is forbidden by policy", err
	}
	if errors.Is(err, externalexec.ErrEndpointDNSResolution) {
		return codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, "external executor host DNS resolution failed", grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			externalexec.ErrEndpointDNSResolution,
			grpcerr.ReasonOptions{Message: "external executor host DNS resolution failed"},
		)
	}
	if errors.Is(err, context.Canceled) {
		return codes.Canceled, runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED, operation + " canceled", grpcerr.WithReasonCodeOptions(
			codes.Canceled,
			runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
			grpcerr.ReasonOptions{Message: operation + " canceled"},
		)
	}
	if errors.Is(err, context.DeadlineExceeded) || isTimeoutError(err) {
		return codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, operation + " timed out", grpcerr.WithReasonCodeOptions(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			grpcerr.ReasonOptions{Message: operation + " timed out"},
		)
	}
	return codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, operation + " transport failed", grpcerr.WithReasonCodeOptions(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		grpcerr.ReasonOptions{Message: operation + " transport failed"},
	)
}

func isTimeoutError(err error) bool {
	type timeoutErr interface {
		Timeout() bool
	}
	var te timeoutErr
	return errors.As(err, &te) && te.Timeout()
}
