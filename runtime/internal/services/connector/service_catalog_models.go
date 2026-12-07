package connector

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/pagination"
)

func (s *Service) ListCatalogProviderModels(ctx context.Context, req *runtimev1.ListCatalogProviderModelsRequest) (*runtimev1.ListCatalogProviderModelsResponse, error) {
	modelCatalog := s.modelCatalogResolver()
	if modelCatalog == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}
	provider := strings.TrimSpace(req.GetProvider())
	if provider == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	record, ok := lookupCatalogProviderRecord(modelCatalog.ListProviders(), provider)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}
	models, _, err := modelCatalog.ListCatalogModelsForProvider(provider)
	if err != nil {
		if errors.Is(err, aicatalog.ErrProviderUnsupported) {
			return nil, catalogModelNotFoundError(err)
		}
		return nil, s.internalProviderError("list_catalog_provider_models", err)
	}

	filterDigest := pagination.FilterDigest(provider)
	cursor, err := pagination.ValidatePageToken(req.GetPageToken(), filterDigest)
	if err != nil {
		return nil, err
	}
	startIdx := 0
	if cursor != "" {
		if idx, convErr := strconv.Atoi(cursor); convErr == nil && idx >= 0 && idx <= len(models) {
			startIdx = idx
		} else {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PAGE_TOKEN_INVALID)
		}
	}
	pageSize := int(req.GetPageSize())
	if pageSize <= 0 {
		pageSize = 100
	} else if pageSize > 500 {
		pageSize = 500
	}
	endIdx := startIdx + pageSize
	if endIdx > len(models) {
		endIdx = len(models)
	}
	nextToken := ""
	if endIdx < len(models) {
		nextToken = pagination.Encode(strconv.Itoa(endIdx), filterDigest)
	}

	items := make([]*runtimev1.CatalogModelSummary, 0, endIdx-startIdx)
	for _, model := range models[startIdx:endIdx] {
		items = append(items, mapCatalogModelSummary(model))
	}

	return &runtimev1.ListCatalogProviderModelsResponse{
		Provider:      modelCatalogProviderEntryFromRecord(record),
		Models:        items,
		NextPageToken: nextToken,
	}, nil
}

func (s *Service) GetCatalogModelDetail(ctx context.Context, req *runtimev1.GetCatalogModelDetailRequest) (*runtimev1.GetCatalogModelDetailResponse, error) {
	modelCatalog := s.modelCatalogResolver()
	if modelCatalog == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}
	provider := strings.TrimSpace(req.GetProvider())
	modelID := strings.TrimSpace(req.GetModelId())
	if provider == "" || modelID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	detail, record, _, err := modelCatalog.GetModelDetail(provider, modelID)
	if err != nil {
		if errors.Is(err, aicatalog.ErrModelNotFound) || errors.Is(err, aicatalog.ErrProviderUnsupported) {
			return nil, catalogModelNotFoundError(err)
		}
		return nil, s.internalProviderError("get_catalog_model_detail", err)
	}
	return &runtimev1.GetCatalogModelDetailResponse{
		Provider: modelCatalogProviderEntryFromRecord(record),
		Model:    mapCatalogModelDetail(detail),
	}, nil
}

func lookupCatalogProviderRecord(records []aicatalog.CatalogProviderRecord, provider string) (aicatalog.CatalogProviderRecord, bool) {
	normalized := strings.ToLower(strings.TrimSpace(provider))
	for _, record := range records {
		if strings.ToLower(strings.TrimSpace(record.Provider)) == normalized {
			return record, true
		}
	}
	return aicatalog.CatalogProviderRecord{}, false
}

func mapCatalogModelSummary(model aicatalog.CatalogModelRecord) *runtimev1.CatalogModelSummary {
	return &runtimev1.CatalogModelSummary{
		Provider:        model.Model.Provider,
		ModelId:         model.Model.ModelID,
		ModelType:       model.Model.ModelType,
		UpdatedAt:       model.Model.UpdatedAt,
		Capabilities:    append([]string(nil), model.Model.Capabilities...),
		Source:          mapCatalogModelSource(model.Source),
		SourceNote:      model.Model.SourceRef.Note,
		HasVoiceCatalog: strings.TrimSpace(model.Model.VoiceSetID) != "",
	}
}

func mapCatalogModelDetail(detail aicatalog.CatalogModelDetailRecord) *runtimev1.CatalogModelDetail {
	primaryCap := ""
	if len(detail.Model.Capabilities) > 0 {
		primaryCap = strings.TrimSpace(detail.Model.Capabilities[0])
	}
	rec := aicatalog.CatalogModelRecord{
		Model:  detail.Model,
		Source: detail.Source,
	}
	requestedDialect := strings.TrimSpace(detail.Model.WireDialectOverrides[primaryCap])
	wireDialect, _ := ResolveProviderWireDialect(detail.Model.Provider, primaryCap, requestedDialect)
	profile := ProjectCloudCapabilityProfile(
		detail.Model.Provider,
		primaryCap,
		catalogProviderModelID(detail.Model),
		wireDialect,
		runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED,
		&rec,
		nil,
	)
	return &runtimev1.CatalogModelDetail{
		Provider:             detail.Model.Provider,
		ModelId:              detail.Model.ModelID,
		ModelType:            detail.Model.ModelType,
		UpdatedAt:            detail.Model.UpdatedAt,
		Capabilities:         append([]string(nil), detail.Model.Capabilities...),
		Pricing:              mapCatalogPricing(detail.Model.Pricing),
		VoiceSetId:           detail.Model.VoiceSetID,
		VoiceDiscoveryMode:   detail.Model.VoiceDiscoveryMode,
		VoiceRefKinds:        append([]string(nil), detail.Model.VoiceRefKinds...),
		SourceRef:            mapCatalogSourceRef(detail.Model.SourceRef),
		Source:               mapCatalogModelSource(detail.Source),
		Voices:               mapCatalogVoices(detail.Voices),
		VoiceWorkflowModels:  mapCatalogWorkflows(detail.VoiceWorkflowModels),
		ModelWorkflowBinding: mapCatalogBinding(detail.ModelWorkflowBinding),
		CapabilityProfile:    profile,
	}
}

func mapCatalogPricing(pricing aicatalog.Pricing) *runtimev1.CatalogPricing {
	return &runtimev1.CatalogPricing{
		Unit:     pricing.Unit,
		Input:    pricing.Input,
		Output:   pricing.Output,
		Currency: pricing.Currency,
		AsOf:     pricing.AsOf,
		Notes:    pricing.Notes,
	}
}

func mapCatalogSourceRef(sourceRef aicatalog.SourceRef) *runtimev1.CatalogSourceRef {
	return &runtimev1.CatalogSourceRef{
		Url:         sourceRef.URL,
		RetrievedAt: sourceRef.RetrievedAt,
		Note:        sourceRef.Note,
		SourceKind:  catalogSourceKindToProto(sourceRef.SourceKind),
	}
}

func catalogSourceKindToProto(sourceKind string) runtimev1.CatalogSourceKind {
	if strings.TrimSpace(sourceKind) == "authenticated_provider_inventory" {
		return runtimev1.CatalogSourceKind_CATALOG_SOURCE_KIND_AUTHENTICATED_PROVIDER_INVENTORY
	}
	return runtimev1.CatalogSourceKind_CATALOG_SOURCE_KIND_PROVIDER_DOCUMENTATION
}

func mapCatalogVoices(voices []aicatalog.VoiceEntry) []*runtimev1.CatalogVoiceEntry {
	if len(voices) == 0 {
		return nil
	}
	out := make([]*runtimev1.CatalogVoiceEntry, 0, len(voices))
	for _, voice := range voices {
		out = append(out, &runtimev1.CatalogVoiceEntry{
			VoiceSetId: voice.VoiceSetID,
			Provider:   voice.Provider,
			VoiceId:    voice.VoiceID,
			Name:       voice.Name,
			Langs:      append([]string(nil), voice.Langs...),
			ModelIds:   append([]string(nil), voice.ModelIDs...),
			SourceRef:  mapCatalogSourceRef(voice.SourceRef),
		})
	}
	return out
}

func mapCatalogWorkflows(workflows []aicatalog.VoiceWorkflowModel) []*runtimev1.CatalogWorkflowModel {
	if len(workflows) == 0 {
		return nil
	}
	out := make([]*runtimev1.CatalogWorkflowModel, 0, len(workflows))
	for _, workflow := range workflows {
		out = append(out, &runtimev1.CatalogWorkflowModel{
			WorkflowModelId:   workflow.WorkflowModelID,
			WorkflowType:      workflow.WorkflowType,
			InputContractRef:  workflow.InputContractRef,
			OutputPersistence: workflow.OutputPersistence,
			TargetModelRefs:   append([]string(nil), workflow.TargetModelRefs...),
			Langs:             append([]string(nil), workflow.Langs...),
			SourceRef:         mapCatalogSourceRef(workflow.SourceRef),
		})
	}
	return out
}

func mapCatalogBinding(binding *aicatalog.ModelWorkflowBinding) *runtimev1.CatalogModelWorkflowBinding {
	if binding == nil {
		return nil
	}
	return &runtimev1.CatalogModelWorkflowBinding{
		ModelId:           binding.ModelID,
		WorkflowModelRefs: append([]string(nil), binding.WorkflowModelRefs...),
		WorkflowTypes:     append([]string(nil), binding.WorkflowTypes...),
	}
}
